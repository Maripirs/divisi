import { redirect } from '@sveltejs/kit';
import { lh } from '$lib/i18n';
import type { RequestHandler } from './$types';

/** The sing game used to be a page of its own here. It is the piece page's
 * Sing mode now, so an old link opens the piece in that mode. A guest's join
 * code goes along; the old `part` and `at` do not, since the game follows the
 * drawer's voice and starts at the top from a link. */
export const GET: RequestHandler = ({ params, url }) => {
	const query = new URLSearchParams();
	const code = url.searchParams.get('code');
	if (code) query.set('code', code);
	query.set('mode', 'sing');
	redirect(303, lh(`/piece/${encodeURIComponent(params.id)}?${query}`));
};
