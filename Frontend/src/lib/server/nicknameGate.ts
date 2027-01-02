import { error, fail, redirect, type Cookies } from '@sveltejs/kit';
import { lh } from '$lib/i18n';
import { m } from '$lib/paraglide/messages';
import { setGuestCookie } from '$lib/server/guestSession';
import {
	authenticateGuest,
	fetchMemberPageGroupId,
	fetchMemberPieceId,
	fetchMembershipGroupId,
	fetchNicknamePublic,
	resumeGuestAccess,
	type NicknameGuestAccess
} from '$lib/server/cleanUrls';
import { guestTabForSegment, isTabSegment, memberTabForSegment, type NicknameGateData } from '$lib/cleanUrls';

/** The `[nickname=nickname]` gate routes (`/sfcc` and `/sfcc/<segment>`).
 * `reroute` (`src/hooks.ts`) already sent members and returning guests to
 * the real page, so whoever lands here is, normally, a visitor with no
 * access yet: they get the group's name and either its guest password
 * prompt or, for a group with no guest password, "ask your director for
 * the join link" (never the code itself; the Backend wouldn't hand it
 * over anyway, see `Backend/app/api/routes/nicknames.py`).
 *
 * The load still re-checks membership and guest cookies first, as a
 * safety net for a `reroute` lookup that failed (a Backend blip). A
 * client-side navigation whose `reroute` answer the browser cached before
 * the visitor logged in or unlocked never gets this far: the server
 * reroutes the data request afresh, so the gate page receives another
 * route's data and reloads itself (see `NicknameGate.svelte`). A logged-out
 * guest's piece link (`/sfcc/der-abend`) is normally rerouted straight to
 * the player, which keeps the clean URL and looks its join code up itself
 * (`resumeGuestPieceAccess`); the gate only redirects to
 * `/piece/{id}?code=...` as a fallback, see `guestPieceFallback`. */

interface GateContext {
	nickname: string;
	segment: string | null;
	token: string | null;
	cookies: Cookies;
	fetch: typeof fetch;
	search: string;
}

function guestPieceFallback(pieceId: string, joinCode: string): string {
	return `/piece/${pieceId}?code=${encodeURIComponent(joinCode)}`;
}

/** Where a guest with access lands for this clean path, when `reroute`
 * didn't already render it in place. For a piece that's
 * `guestPieceFallback`: a logged-out guest's piece link is meant to be
 * rerouted to the player (clean URL kept), so reaching the gate with
 * access means that lookup failed (a Backend blip during `reroute`) or the
 * visitor is signed in to an account that isn't a member, which the
 * player's own code lookup doesn't cover. Either way the old
 * `/piece/{id}?code=...` redirect still works, and the visitor has already
 * passed this group's password, so the code in it is theirs to see. */
function guestDestination(access: NicknameGuestAccess, segment: string | null): string | null {
	if (access.piece_id) return guestPieceFallback(access.piece_id, access.join_code);
	if (segment !== null && !isTabSegment(segment) && !access.page_slug) return null;
	const tab = access.page_slug ?? guestTabForSegment(segment);
	return `/join/${access.join_code}${tab ? `?tab=${tab}` : ''}`;
}

export async function loadNicknameGate(ctx: GateContext): Promise<{ gate: NicknameGateData }> {
	const { nickname, segment, token, cookies, fetch } = ctx;
	// A piece or custom page; the two share one namespace.
	const slug = isTabSegment(segment) ? null : segment;

	if (token) {
		const groupId = await fetchMembershipGroupId(nickname, token, fetch);
		if (groupId) {
			if (slug === null) {
				const tab = memberTabForSegment(segment);
				throw redirect(303, lh(`/groups/${groupId}${tab ? `?tab=${tab}` : ctx.search}`));
			}
			const pieceId = await fetchMemberPieceId(nickname, slug, token, fetch);
			if (pieceId) throw redirect(303, lh(`/piece/${pieceId}${ctx.search}`));
			if (await fetchMemberPageGroupId(nickname, slug, token, fetch)) {
				throw redirect(303, lh(`/groups/${groupId}?tab=${slug}`));
			}
			throw error(404, m.clean_url_piece_not_found());
		}
	}

	const { info, status } = await fetchNicknamePublic(nickname, fetch);
	if (!info) {
		if (status === 404) throw error(404, m.errors_group_not_found());
		throw error(503, m.errors_could_not_reach_server());
	}

	if (info.guest_password_required) {
		const access = await resumeGuestAccess(nickname, slug, cookies, fetch);
		if (access) {
			const destination = guestDestination(access, segment);
			if (!destination) throw error(404, m.clean_url_piece_not_found());
			throw redirect(303, lh(destination));
		}
	}

	return {
		gate: {
			nickname: info.nickname,
			segment,
			groupName: info.group_name,
			passwordRequired: info.guest_password_required,
			loggedIn: token !== null
		}
	};
}

/** `?/unlock`: the guest password form. A plain (non-enhanced) form post on
 * purpose, so success is a full page load of the destination: the browser
 * may have cached a client-side `reroute` answer for this clean URL from
 * before it had a guest cookie, and a full load always asks again. On
 * success the per-group guest cookie is set exactly as `/join/{code}/auth`
 * would, then:
 *  - group URL, a tab or a custom page open to guests: back to the same
 *    clean URL, which `reroute` now serves as the guest view
 *    (`/join/{code}`), on that tab
 *  - piece URL: back to the same clean URL too, which `reroute` now serves
 *    as the guest player (`/piece/{id}`, code looked up server-side by its
 *    load, never in the address bar). A signed-in non-member, or a
 *    response with no token to put in the cookie, goes to
 *    `/piece/{id}?code=...` instead (see `guestPieceFallback`). A slug that
 *    guests can't open lands on the group.
 *
 * History works out as it does for a tab URL: the player sits on the
 * same clean URL the gate was on, and any later load of it (cookie now
 * set) reroutes to the player rather than re-prompting. */
export async function unlockNicknameGate(
	nickname: string,
	segment: string | null,
	request: Request,
	cookies: Cookies,
	fetchFn: typeof fetch,
	token: string | null = null
) {
	const form = await request.formData();
	const password = String(form.get('password') ?? '');
	const slug = isTabSegment(segment) ? null : segment;

	const result = await authenticateGuest(nickname, password, slug, fetchFn);
	if ('status' in result) {
		if (result.status === 401) return fail(401, { unlockError: 'wrong' as const });
		if (result.status === 429) return fail(429, { unlockError: 'throttled' as const });
		if (result.status === 403) return fail(403, { unlockError: 'no_guest_access' as const });
		if (result.status === 404) throw error(404, m.errors_group_not_found());
		return fail(503, { unlockError: 'server' as const });
	}

	const { access } = result;
	if (access.token) setGuestCookie(cookies, access.join_code, access.token);
	const groupPath = `/${nickname.toLowerCase()}`;
	if (access.piece_id) {
		if (access.token && !token) throw redirect(303, lh(`${groupPath}/${segment!.toLowerCase()}`));
		throw redirect(303, lh(guestPieceFallback(access.piece_id, access.join_code)));
	}
	const opens = segment !== null && (slug === null || access.page_slug);
	throw redirect(303, lh(`${groupPath}${opens ? `/${segment.toLowerCase()}` : ''}`));
}
