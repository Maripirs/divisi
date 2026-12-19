import { redirect } from '@sveltejs/kit';
import { lh } from '$lib/i18n';
import { loadNicknameGate, unlockNicknameGate } from '$lib/server/nicknameGate';
import type { Actions, PageServerLoad } from './$types';

/** `/<nickname>` for a visitor `reroute` didn't already send to the real
 * group page (see `$lib/server/nicknameGate.ts`). An uppercase spelling
 * first lands on its canonical lowercase URL. */
export const load: PageServerLoad = async ({ params, locals, cookies, fetch, url }) => {
	const nickname = params.nickname.toLowerCase();
	if (nickname !== params.nickname) throw redirect(308, lh(`/${nickname}${url.search}`));
	return loadNicknameGate({ nickname, segment: null, token: locals.token, cookies, fetch, search: url.search });
};

export const actions: Actions = {
	unlock: ({ params, request, cookies, fetch }) => unlockNicknameGate(params.nickname, null, request, cookies, fetch)
};
