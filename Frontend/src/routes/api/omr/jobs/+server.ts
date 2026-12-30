import { json } from '@sveltejs/kit';
import { backendErrorResponse, backendJson } from '$lib/server/backend';
import type { OmrJobListItem } from '$lib/server/backendTypes';
import type { RequestHandler } from './$types';

/** Proxies the Backend's `GET /omr/jobs`: the signed-in user's own OMR
 * jobs, newest first, for the header alert (`$lib/stores/omrJobs.svelte.ts`).
 * Same authenticated-proxy shape as `piece/[id]/annotations/+server.ts`:
 * `locals.token` is attached server-side. Under `/api` so it adds no
 * top-level segment a group nickname could claim. A logged-out visitor has
 * no jobs, so an empty list rather than a 401. */
export const GET: RequestHandler = async ({ locals, fetch }) => {
	if (!locals.token) return json([] as OmrJobListItem[]);
	try {
		return json(await backendJson<OmrJobListItem[]>(locals.token, '/omr/jobs', undefined, fetch));
	} catch (err) {
		return backendErrorResponse(err);
	}
};
