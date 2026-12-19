import { json } from '@sveltejs/kit';
import { parseCleanPath } from '$lib/cleanUrls';
import { resolveCleanPath } from '$lib/server/cleanUrls';
import type { RequestHandler } from './$types';

/** `src/hooks.ts`'s `reroute` asks this where a clean path (`/sfcc`,
 * `/sfcc/carpool`, `/sfcc/der-abend`) should actually render, both on the
 * server and, during client-side navigation, from the browser (same
 * origin, so the httpOnly session and guest cookies ride along). Answers
 * `{ target: '/groups/{id}' | '/piece/{id}' | '/join/{code}' | null }`,
 * see `resolveCleanPath` for who gets which. `null` leaves the path on the
 * `[nickname]` gate routes.
 *
 * Never cached: the answer depends on who's asking. */
export const GET: RequestHandler = async ({ url, locals, cookies, fetch }) => {
	const clean = parseCleanPath(url.searchParams.get('path') ?? '');
	const target = clean ? await resolveCleanPath(clean, locals.token, cookies, fetch) : null;
	return json({ target }, { headers: { 'cache-control': 'private, no-store' } });
};
