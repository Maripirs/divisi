import { json } from '@sveltejs/kit';
import { backendErrorResponse, backendJson } from '$lib/server/backend';
import type { OmrJobOut } from '$lib/server/backendTypes';
import type { RequestHandler } from './$types';

/** Proxies the Backend's `GET /omr/jobs/{id}`: one job's status and
 * per-page progress, polled while it runs (`$lib/stores/omrJobs.svelte.ts`).
 * 404 for a job that isn't the caller's, same as the Backend. */
export const GET: RequestHandler = async ({ params, locals, fetch }) => {
	if (!locals.token) return json({ detail: 'Not authenticated' }, { status: 401 });
	try {
		return json(
			await backendJson<OmrJobOut>(locals.token, `/omr/jobs/${encodeURIComponent(params.id)}`, undefined, fetch)
		);
	} catch (err) {
		return backendErrorResponse(err);
	}
};
