import { json } from '@sveltejs/kit';
import { backendErrorResponse, backendJson } from '$lib/server/backend';
import type { RequestHandler } from './$types';

/** Proxies the Backend's `GET /omr/jobs/{id}/cleanup-report`: what part
 * linking and clef snapping changed, with the low-confidence systems Review
 * & edit lists first (`$lib/omr/cleanupReport.ts` reads it). Passed through
 * as is. Any admin of the job's piece can read it (Review & edit finds the
 * job on the library entry's `latest_omr_job`); 404 until the job's cleanup
 * ran, or for anyone else, same as the Backend. */
export const GET: RequestHandler = async ({ params, locals, fetch }) => {
	if (!locals.token) return json({ detail: 'Not authenticated' }, { status: 401 });
	try {
		return json(
			await backendJson<unknown>(
				locals.token,
				`/omr/jobs/${encodeURIComponent(params.id)}/cleanup-report`,
				undefined,
				fetch
			)
		);
	} catch (err) {
		return backendErrorResponse(err);
	}
};
