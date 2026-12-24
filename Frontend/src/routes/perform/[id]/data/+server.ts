import { json } from '@sveltejs/kit';
import { backendJson, BackendApiError } from '$lib/server/backend';
import { subjectFromToken } from '$lib/server/jwt';
import type { GroupOut, SetListOut } from '$lib/server/backendTypes';
import type { SetListData } from '$lib/offline/setLists';
import type { RequestHandler } from './$types';

/** Everything the performance view needs to know about one set list. Fetched
 * by the page itself, not in a server `load`, so the page can open at once
 * and fall back to the copy saved on the device. */
export const GET: RequestHandler = async ({ params, locals, fetch }) => {
	const userId = locals.token ? subjectFromToken(locals.token) : null;
	if (!locals.token || !userId) return new Response(null, { status: 401 });
	try {
		const [setList, groups] = await Promise.all([
			backendJson<SetListOut>(locals.token, `/set-lists/${encodeURIComponent(params.id)}`, undefined, fetch),
			backendJson<GroupOut[]>(locals.token, '/groups', undefined, fetch)
		]);
		const group = groups.find(({ id }) => id === setList.group_id);
		const data: SetListData = { userId, setList, isAdmin: group?.role === 'admin', groupName: group?.name ?? '' };
		return json(data);
	} catch (err) {
		if (err instanceof BackendApiError) return new Response(null, { status: err.status });
		throw err;
	}
};
