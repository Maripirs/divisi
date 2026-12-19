import type { Cookies } from '@sveltejs/kit';
import { PUBLIC_API_BASE_URL } from '$env/static/public';
import { backendJson, BackendApiError } from '$lib/server/backend';
import { allGuestTokens } from '$lib/server/guestSession';
import { isTabSegment, type CleanPath } from '$lib/cleanUrls';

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
	pieceSlug: string | null,
	cookies: Cookies,
	fetchFn: typeof fetch
): Promise<NicknameGuestAccess | null> {
	const tokens = allGuestTokens(cookies);
	if (tokens.length === 0) return null;
	return orNull(
		backendJson<NicknameGuestAccess>(
			null,
			`${nicknamePath(nickname)}/guest-resume`,
			{ method: 'POST', body: JSON.stringify({ tokens, piece_slug: pieceSlug }) },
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
	pieceSlug: string | null,
	fetchFn: typeof fetch
): Promise<{ access: NicknameGuestAccess } | { status: number }> {
	try {
		const res = await fetchFn(`${PUBLIC_API_BASE_URL}${nicknamePath(nickname)}/guest-auth`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ password, piece_slug: pieceSlug }),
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
 *  - a signed-in member: `/groups/{id}` for the bare URL or a tab (the
 *    group page reads the tab back out of the address bar), `/piece/{id}`
 *    for a piece slug
 *  - a returning guest of a password group (holds a guest-token cookie
 *    for it): `/join/{code}`, the guest view, still under the clean URL
 *  - anyone else, and every guest piece link: `null`. A guest's piece
 *    player needs `?code=` in its URL, which a reroute can't add, so the
 *    gate page redirects them to `/piece/{id}?code=...` instead.
 *
 * The id/code in the answer only ever reaches a caller who already has
 * it: a member, or a guest who already passed this group's password. */
export async function resolveCleanPath(
	clean: CleanPath,
	token: string | null,
	cookies: Cookies,
	fetchFn: typeof fetch
): Promise<string | null> {
	const wantsPiece = clean.segment !== null && !isTabSegment(clean.segment);
	if (token) {
		if (wantsPiece) {
			const pieceId = await fetchMemberPieceId(clean.nickname, clean.segment!, token, fetchFn);
			if (pieceId) return `/piece/${pieceId}`;
		} else {
			const groupId = await fetchMembershipGroupId(clean.nickname, token, fetchFn);
			if (groupId) return `/groups/${groupId}`;
		}
	}
	if (wantsPiece) return null;
	const access = await resumeGuestAccess(clean.nickname, null, cookies, fetchFn);
	return access ? `/join/${access.join_code}` : null;
}
