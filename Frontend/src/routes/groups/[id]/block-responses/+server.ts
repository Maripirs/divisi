import { proxyAnswer } from '$lib/server/blockAnswers';
import type { RequestHandler } from './$types';

/** A member's answer to a custom page block, or an admin removing one. A
 * route rather than a form action: an action would reload the whole group. */
export const POST: RequestHandler = ({ request, params, locals, fetch }) =>
	proxyAnswer(
		`/groups/${encodeURIComponent(params.id)}`,
		request,
		locals.token ? { Authorization: `Bearer ${locals.token}` } : {},
		fetch
	);
