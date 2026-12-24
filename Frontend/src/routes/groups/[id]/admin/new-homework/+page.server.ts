import { error, fail, redirect } from '@sveltejs/kit';
import { backendFetch, backendJson, BackendApiError } from '$lib/server/backend';
import { m } from '$lib/paraglide/messages';
import { lh } from '$lib/i18n';
import { groupHref, isNicknameShaped } from '$lib/cleanUrls';
import type { GroupOut, LibraryEntryOut } from '$lib/server/backendTypes';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent, locals, fetch, params }) => {
	const { user } = await parent();
	if (!user) throw redirect(303, lh(`/login?redirectTo=/groups/${params.id}/admin/new-homework`));

	const groups = await backendJson<GroupOut[]>(locals.token, '/groups', undefined, fetch);
	const group = groups.find((g) => g.id === params.id);
	if (!group) throw error(404, m.errors_group_not_found());
	if (group.role !== 'admin') throw error(403, m.errors_admin_required());

	const library = await backendJson<LibraryEntryOut[]>(locals.token, '/library/pieces', undefined, fetch);
	// An archived piece is hidden from members, so it's no homework target.
	const tracks = library.filter(
		(entry) => entry.owner_type === 'group' && entry.owner_id === group.id && !entry.archived_at
	);

	return { group, tracks };
};

export const actions: Actions = {
	default: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const pieceId = String(form.get('pieceId') ?? '') || null;
		const rangeMode = String(form.get('rangeMode') ?? 'full');
		const measureFrom = String(form.get('measureFrom') ?? '');
		const measureTo = String(form.get('measureTo') ?? '');
		const dueDate = String(form.get('dueDate') ?? '');
		const instructions = String(form.get('instructions') ?? '');
		const title = String(form.get('title') ?? '');
		const groupNickname = String(form.get('groupNickname') ?? '');

		if (!pieceId) return fail(400, { error: m.new_homework_choose_piece() });

		const range = rangeMode === 'measures' && measureFrom && measureTo ? `mm. ${measureFrom}-${measureTo}` : 'Full piece';

		try {
			await backendFetch(
				locals.token,
				`/groups/${params.id}/homework`,
				{
					method: 'POST',
					body: JSON.stringify({
						piece_id: pieceId,
						title,
						range,
						instructions,
						due_date: dueDate || null
					})
				},
				fetch
			);
		} catch (err) {
			if (err instanceof BackendApiError) return fail(err.status, { error: err.message });
			throw err;
		}

		// The form's own copy of the nickname, so landing back on the group
		// keeps its clean URL without another `/groups` round trip. Only ever
		// shapes the path (a tampered one just opens some other gate page).
		const nickname = isNicknameShaped(groupNickname) ? groupNickname : null;
		throw redirect(303, lh(groupHref({ id: params.id, nickname }, '?view=admin')));
	}
};
