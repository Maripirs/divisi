import { error, redirect } from '@sveltejs/kit';
import { lh } from '$lib/i18n';
import { m } from '$lib/paraglide/messages';
import { parseCleanPath } from '$lib/cleanUrls';
import { loadNicknameGate, unlockNicknameGate } from '$lib/server/nicknameGate';
import type { Actions, PageServerLoad } from './$types';

/** `/<nickname>/<tab>` or `/<nickname>/<piece-slug>` for a visitor
 * `reroute` didn't already send to the real page (see
 * `$lib/server/nicknameGate.ts`). Same gate as the bare nickname; after
 * unlocking, a tab lands on that tab and a piece on its player. */
export const load: PageServerLoad = async ({ params, locals, cookies, fetch, url }) => {
	if (!parseCleanPath(`/${params.nickname}/${params.segment}`)) throw error(404, m.clean_url_piece_not_found());
	const nickname = params.nickname.toLowerCase();
	const segment = params.segment.toLowerCase();
	if (nickname !== params.nickname || segment !== params.segment) {
		throw redirect(308, lh(`/${nickname}/${segment}${url.search}`));
	}
	return loadNicknameGate({ nickname, segment, token: locals.token, cookies, fetch, search: url.search });
};

export const actions: Actions = {
	unlock: ({ params, request, cookies, fetch }) =>
		unlockNicknameGate(params.nickname, params.segment, request, cookies, fetch)
};
