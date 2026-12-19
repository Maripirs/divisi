import type { Reroute } from '@sveltejs/kit';
import { deLocalizeUrl } from '$lib/paraglide/runtime';
import { isRerouteTarget, parseCleanPath } from '$lib/cleanUrls';

/** i18n: SvelteKit routes never actually live under `/es/...` on disk — this
 * strips the locale prefix before route matching, so `/es/login` resolves
 * to the same `+page.svelte` as `/login`; the locale itself is picked up
 * server-side in `hooks.server.ts`'s `paraglideMiddleware`.
 *
 * Clean URLs: a nickname path (`/sfcc`, `/sfcc/carpool`, `/sfcc/der-abend`,
 * see `$lib/cleanUrls.ts`) renders an existing route while the address bar
 * keeps the clean URL. Who sees what depends on the session, so the
 * mapping comes from `/api/clean-url` (server-side the session cookie is
 * forwarded by SvelteKit's `fetch`, client-side the browser sends it):
 * a member gets `/groups/{id}` or `/piece/{id}`, a returning guest
 * `/join/{code}`, and anyone else stays on the path itself, which the
 * `[nickname=nickname]` gate routes pick up. Any app route, static file,
 * or non-nickname-shaped path skips the lookup entirely, and a failed
 * lookup also just falls through to the gate routes. */
export const reroute: Reroute = async ({ url, fetch }) => {
	const pathname = deLocalizeUrl(url).pathname;
	if (!parseCleanPath(pathname)) return pathname;
	try {
		const res = await fetch(`/api/clean-url?path=${encodeURIComponent(pathname)}`);
		if (res.ok) {
			const { target } = (await res.json()) as { target: unknown };
			if (isRerouteTarget(target)) return target;
		}
	} catch {
		// Fall through to the gate routes.
	}
	return pathname;
};
