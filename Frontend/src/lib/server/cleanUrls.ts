import type { Cookies } from '@sveltejs/kit';
import { PUBLIC_API_BASE_URL } from '$env/static/public';
import { backendJson, BackendApiError } from '$lib/server/backend';
import { allGuestTokens } from '$lib/server/guestSession';
import { isTabSegment, parseCleanPath, type CleanPath } from '$lib/cleanUrls';

/** Server half of the clean URLs (`/sfcc`, `/sfcc/carpool`,
 * `/sfcc/der-abend`): the Backend's `/nicknames/...` lookups, shared by
 * the `reroute` resolver endpoint (`routes/api/clean-url`) and the
 * `[nickname]` gate pages. Every function here fails soft (`null`) on a
 * Backend refusal, so the caller falls through to the gate page or a 404
 * rather than an error screen. */

export interface NicknamePublic {
	group_name: string;
	nickname: string;
	guest_password_required: boolean;
}

export interface NicknameGuestAccess {
	join_code: string;
	token: string | null;
	piece_id: string | null;
	/** The requested slug, when it names a custom page open to guests. */
	page_slug: string | null;
}

function nicknamePath(nickname: string): string {
	return `/nicknames/${encodeURIComponent(nickname.toLowerCase())}`;
}

/** Wraps a Backend call so any HTTP refusal (404 for "not a member", a
 * synthetic 503 for a cold Backend, ...) reads as `null`. Anything that
 * isn't a Backend answer is rethrown. */
async function orNull<T>(promise: Promise<T>): Promise<T | null> {
	try {
		return await promise;
	} catch (err) {
		if (err instanceof BackendApiError) return null;
		throw err;
	}
}

/** The group id behind a nickname, for a signed-in member or admin only. */
export function fetchMembershipGroupId(nickname: string, token: string, fetchFn: typeof fetch): Promise<string | null> {
	return orNull(
		backendJson<{ group_id: string }>(token, `${nicknamePath(nickname)}/membership`, undefined, fetchFn).then(
			(r) => r.group_id
		)
	);
}

/** `/<nickname>/<slug>` for a signed-in member (archived: admins only). */
export function fetchMemberPieceId(
	nickname: string,
	slug: string,
	token: string,
	fetchFn: typeof fetch
): Promise<string | null> {
	return orNull(
		backendJson<{ piece_id: string }>(
			token,
			`${nicknamePath(nickname)}/pieces/${encodeURIComponent(slug.toLowerCase())}`,
			undefined,
			fetchFn
		).then((r) => r.piece_id)
	);
}

/** The group to open `/<nickname>/<slug>` in, when the slug is one of its
 * custom pages and the caller a member. */
export function fetchMemberPageGroupId(
	nickname: string,
	slug: string,
	token: string,
	fetchFn: typeof fetch
): Promise<string | null> {
	return orNull(
		backendJson<{ group_id: string }>(
			token,
			`${nicknamePath(nickname)}/pages/${encodeURIComponent(slug.toLowerCase())}`,
			undefined,
			fetchFn
		).then((r) => r.group_id)
	);
}

/** The unauthenticated lookup: group name and whether it has a guest
 * password, nothing else. `status` is the Backend's answer when there is
 * no info (404 unknown nickname, 503 unreachable, 429 throttled). */
export async function fetchNicknamePublic(
	nickname: string,
	fetchFn: typeof fetch
): Promise<{ info: NicknamePublic | null; status: number }> {
	try {
		return { info: await backendJson<NicknamePublic>(null, `${nicknamePath(nickname)}/public`, undefined, fetchFn), status: 200 };
	} catch (err) {
		if (err instanceof BackendApiError) return { info: null, status: err.status };
		throw err;
	}
}

/** A returning guest: any guest-token cookie this browser holds that the
 * Backend recognizes as this nickname's group's. Skips the call entirely
 * when there are no guest cookies at all (the common logged-out case). */
export async function resumeGuestAccess(
	nickname: string,
	slug: string | null,
	cookies: Cookies,
	fetchFn: typeof fetch
): Promise<NicknameGuestAccess | null> {
	const tokens = allGuestTokens(cookies);
	if (tokens.length === 0) return null;
	return orNull(
		backendJson<NicknameGuestAccess>(
			null,
			`${nicknamePath(nickname)}/guest-resume`,
			{ method: 'POST', body: JSON.stringify({ tokens, piece_slug: slug }) },
			fetchFn
		)
	);
}

/** The guest password check. Unlike the lookups above this one reports
 * *why* it failed (wrong password vs. throttled vs. no guest access), so
 * the gate form can say so. */
export async function authenticateGuest(
	nickname: string,
	password: string,
	slug: string | null,
	fetchFn: typeof fetch
): Promise<{ access: NicknameGuestAccess } | { status: number }> {
	try {
		const res = await fetchFn(`${PUBLIC_API_BASE_URL}${nicknamePath(nickname)}/guest-auth`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ password, piece_slug: slug }),
			signal: AbortSignal.timeout(20_000)
		});
		if (res.ok) return { access: (await res.json()) as NicknameGuestAccess };
		return { status: res.status };
	} catch {
		return { status: 503 };
	}
}

/** Where `reroute` should send a clean path, or `null` to leave it on the
 * `[nickname]` gate routes:
 *
 *  - a signed-in member: `/groups/{id}` for the bare URL, a tab or a custom
 *    page (the group page reads which out of the address bar),
 *    `/piece/{id}` for a piece slug
 *  - a returning guest of a password group (holds a guest-token cookie
 *    for it): `/join/{code}`, the guest view, still under the clean URL,
 *    tabs and custom pages open to guests included,
 *    or `/piece/{id}` for one of the guest view's pieces. The guest player
 *    doesn't get its join code from this answer (a reroute target can't
 *    carry a query string): `routes/piece/[id]/+page.server.ts` sees the
 *    clean URL in its own `url` and resolves the code again from the same
 *    cookie, see `resumeGuestPieceAccess`.
 *  - a signed-in non-member on a piece link: `null`, even holding a guest
 *    cookie. The piece page's guest code lookup is logged-out only (a
 *    session takes the member path there), so the gate page sends them to
 *    `/piece/{id}?code=...` as before.
 *  - anyone else: `null`.
 *
 * The id/code in the answer only ever reaches a caller who already has
 * it: a member, or a guest who already passed this group's password. */
export async function resolveCleanPath(
	clean: CleanPath,
	token: string | null,
	cookies: Cookies,
	fetchFn: typeof fetch
): Promise<string | null> {
	const slug = isTabSegment(clean.segment) ? null : clean.segment;
	if (token) {
		if (slug !== null) {
			const pieceId = await fetchMemberPieceId(clean.nickname, slug, token, fetchFn);
			if (pieceId) return `/piece/${pieceId}`;
			const groupId = await fetchMemberPageGroupId(clean.nickname, slug, token, fetchFn);
			if (groupId) return `/groups/${groupId}`;
		} else {
			const groupId = await fetchMembershipGroupId(clean.nickname, token, fetchFn);
			if (groupId) return `/groups/${groupId}`;
		}
	}
	const access = await resumeGuestAccess(clean.nickname, slug, cookies, fetchFn);
	if (!access) return null;
	if (slug === null || access.page_slug) return `/join/${access.join_code}`;
	return access.piece_id && !token ? `/piece/${access.piece_id}` : null;
}

/** The guest player's join code for a logged-out visit to a clean piece
 * URL (`/sfcc/der-abend`), which `reroute` rendered as `/piece/{id}`
 * without any `?code=`. `pathname` is the de-localized address-bar path
 * (under `reroute`, a load's `url` is still the clean URL); anything that
 * isn't a clean piece path returns `null`, so a bare `/piece/{id}` visit
 * never comes through here.
 *
 * The code comes from the same `guest-resume` check `resolveCleanPath`
 * just made, so it only reaches a browser holding a valid guest token for
 * this group, and it never goes into a URL the guest sees: the page keeps
 * the clean address and passes the code to its own proxy calls. `null`
 * too when the slug resolves to some other piece than `pieceId` (a stale
 * client-side `reroute` answer, say), rather than trusting either one. */
export async function resumeGuestPieceAccess(
	pathname: string,
	pieceId: string,
	cookies: Cookies,
	fetchFn: typeof fetch
): Promise<{ joinCode: string; nickname: string } | null> {
	const clean = parseCleanPath(pathname);
	if (!clean || clean.segment === null || isTabSegment(clean.segment)) return null;
	const access = await resumeGuestAccess(clean.nickname, clean.segment, cookies, fetchFn);
	if (!access || access.piece_id !== pieceId) return null;
	return { joinCode: access.join_code, nickname: clean.nickname.toLowerCase() };
}
