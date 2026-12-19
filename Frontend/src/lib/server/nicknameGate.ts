import { error, fail, redirect, type Cookies } from '@sveltejs/kit';
import { lh } from '$lib/i18n';
import { m } from '$lib/paraglide/messages';
import { setGuestCookie } from '$lib/server/guestSession';
import {
	authenticateGuest,
	fetchMemberPieceId,
	fetchMembershipGroupId,
	fetchNicknamePublic,
	resumeGuestAccess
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
 * safety net for a client-side navigation whose `reroute` answer the
 * browser cached before the visitor logged in, and as the one place a
 * guest piece link (`/sfcc/der-abend`) is resolved: the guest player needs
 * `?code=` in its own URL, so that's a redirect to `/piece/{id}?code=...`
 * rather than a reroute. */

interface GateContext {
	nickname: string;
	segment: string | null;
	token: string | null;
	cookies: Cookies;
	fetch: typeof fetch;
	search: string;
}

/** Where a guest with access lands for this clean path. */
function guestDestination(joinCode: string, segment: string | null, pieceId: string | null): string | null {
	if (segment !== null && !isTabSegment(segment)) return pieceId ? `/piece/${pieceId}?code=${encodeURIComponent(joinCode)}` : null;
	const tab = guestTabForSegment(segment);
	return `/join/${joinCode}${tab ? `?tab=${tab}` : ''}`;
}

export async function loadNicknameGate(ctx: GateContext): Promise<{ gate: NicknameGateData }> {
	const { nickname, segment, token, cookies, fetch } = ctx;
	const wantsPiece = segment !== null && !isTabSegment(segment);

	if (token) {
		const groupId = await fetchMembershipGroupId(nickname, token, fetch);
		if (groupId) {
			if (!wantsPiece) {
				const tab = memberTabForSegment(segment);
				throw redirect(303, lh(`/groups/${groupId}${tab ? `?tab=${tab}` : ctx.search}`));
			}
			const pieceId = await fetchMemberPieceId(nickname, segment!, token, fetch);
			if (pieceId) throw redirect(303, lh(`/piece/${pieceId}${ctx.search}`));
			throw error(404, m.clean_url_piece_not_found());
		}
	}

	const { info, status } = await fetchNicknamePublic(nickname, fetch);
	if (!info) {
		if (status === 404) throw error(404, m.errors_group_not_found());
		throw error(503, m.errors_could_not_reach_server());
	}

	if (info.guest_password_required) {
		const access = await resumeGuestAccess(nickname, wantsPiece ? segment : null, cookies, fetch);
		if (access) {
			const destination = guestDestination(access.join_code, segment, access.piece_id);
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
 *  - group URL or a tab: back to the same clean URL, which `reroute` now
 *    serves as the guest view (`/join/{code}`), tab included
 *  - piece URL: the guest player at `/piece/{id}?code=...`. A slug that
 *    isn't one of the group's shared pieces lands on the group instead. */
export async function unlockNicknameGate(
	nickname: string,
	segment: string | null,
	request: Request,
	cookies: Cookies,
	fetchFn: typeof fetch
) {
	const form = await request.formData();
	const password = String(form.get('password') ?? '');
	const wantsPiece = segment !== null && !isTabSegment(segment);

	const result = await authenticateGuest(nickname, password, wantsPiece ? segment : null, fetchFn);
	if ('status' in result) {
		if (result.status === 401) return fail(401, { unlockError: 'wrong' as const });
		if (result.status === 429) return fail(429, { unlockError: 'throttled' as const });
		if (result.status === 403) return fail(403, { unlockError: 'no_guest_access' as const });
		if (result.status === 404) throw error(404, m.errors_group_not_found());
		return fail(503, { unlockError: 'server' as const });
	}

	const { access } = result;
	if (access.token) setGuestCookie(cookies, access.join_code, access.token);
	if (wantsPiece && access.piece_id) {
		throw redirect(303, lh(`/piece/${access.piece_id}?code=${encodeURIComponent(access.join_code)}`));
	}
	throw redirect(303, lh(`/${nickname.toLowerCase()}${segment && !wantsPiece ? `/${segment.toLowerCase()}` : ''}`));
}
