import { redirect } from '@sveltejs/kit';
import { lh } from '$lib/i18n';
import { getPiece } from '$lib/pieces/registry';
import type { PageServerLoad } from './$types';

/** The sing game is only ever a step on from the piece page, which owns every
 * way in (login, a group's join code, a guest password). A visitor with none
 * of those goes there first. */
export const load: PageServerLoad = ({ params, locals, url }) => {
	if (!locals.token && !url.searchParams.get('code') && !getPiece(params.id)) {
		redirect(303, lh(`/piece/${encodeURIComponent(params.id)}`));
	}
	return { id: params.id };
};
