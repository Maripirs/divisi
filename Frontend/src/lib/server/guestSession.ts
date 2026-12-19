import type { Cookies } from '@sveltejs/kit';
import { normalizeJoinCode } from '$lib/joinCode';

/** The guest counterpart to `$lib/server/session.ts`. A visitor who clears
 * a group's guest-password gate on `/join/[code]` gets an opaque signed
 * guest token from the Backend (`POST /guest/{code}/auth`), which we stash
 * in a per-group httpOnly cookie so every later `/guest/{code}...` fetch
 * can prove the browser is authorized without ever re-prompting — and
 * without the token (or the password) ever being visible to client JS or
 * sitting in a browser-visible URL. One cookie per group (keyed by join
 * code) so authorizing group A never implies group B.
 *
 * Read only from server code (`+server.ts` / `+page.server.ts`), same as
 * the member session cookie. There is no `hooks.server.ts` hook populating
 * a `locals` field for it: the set of routes that need it is small and each
 * reads its own group's cookie explicitly via `readGuestCookie`. */

/** Join codes are generated as `[A-Z0-9]{8}` (see Backend's
 * `app/core/join_codes.py`); callers may pass a lowercased/mixed-case or
 * dash-chunked code from a URL, so every helper here normalizes it
 * (`normalizeJoinCode`) before building the name. */
export function guestCookieName(code: string): string {
	return `divisi_guest_${normalizeJoinCode(code)}`;
}

/** Must track the Backend's `guest_token_expire_minutes` (30 days at time
 * of writing). Outliving the token itself just means a stale cookie that
 * the Backend rejects with a 401, which the piece-page gate / join-page
 * prompt then recover from by re-authing — harmless, but pointless. */
const GUEST_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export function setGuestCookie(cookies: Cookies, code: string, token: string): void {
	cookies.set(guestCookieName(code), token, {
		path: '/',
		httpOnly: true,
		// Dev and prod are both real HTTPS (see vite.config.ts's basicSsl
		// plugin), same reasoning as the member session cookie — no need to
		// branch this on `dev`.
		secure: true,
		sameSite: 'lax',
		maxAge: GUEST_SESSION_MAX_AGE_SECONDS
	});
}

export function clearGuestCookie(cookies: Cookies, code: string): void {
	cookies.delete(guestCookieName(code), { path: '/' });
}

export function readGuestCookie(cookies: Cookies, code: string): string | null {
	return cookies.get(guestCookieName(code)) ?? null;
}

/** For an entry point that doesn't already know which group it's dealing
 * with (the bare `/` root, `/home`) -- `readGuestCookie` needs the join
 * code up front, which those routes don't have. Scans every cookie on the
 * request for the `divisi_guest_<CODE>` shape and returns the first code
 * found, so a visitor who already cleared a group's guest-password gate
 * lands back in that group instead of the generic logged-out `/welcome`/
 * `/login` redirect. A device holding more than one group's guest cookie
 * (joined two choirs, say) just gets routed to whichever one the browser
 * happens to list first -- better than neither, and the common case is one
 * guest group per device anyway. */
export function findAnyGuestJoinCode(cookies: Cookies): string | null {
	const prefix = 'divisi_guest_';
	for (const { name } of cookies.getAll()) {
		if (name.startsWith(prefix)) return name.slice(prefix.length);
	}
	return null;
}

/** Every guest token this browser holds, across all groups. For the clean
 * URL entry (`/<nickname>`), which doesn't know the group's join code (the
 * cookie key) up front: the Backend's `POST /nicknames/{n}/guest-resume`
 * picks out whichever token, if any, was minted for that nickname's group.
 * Capped to match the Backend's own limit on that request. */
export function allGuestTokens(cookies: Cookies): string[] {
	const prefix = 'divisi_guest_';
	return cookies
		.getAll()
		.filter(({ name }) => name.startsWith(prefix))
		.map(({ value }) => value)
		.slice(0, 20);
}
