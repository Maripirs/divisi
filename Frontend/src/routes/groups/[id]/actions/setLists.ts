import { fail } from '@sveltejs/kit';
import { backendFetch } from '$lib/server/backend';
import { m } from '$lib/paraglide/messages';
import type { Actions } from '../$types';
import { runAction } from './_shared';

export const setListActions = {
	// Admin-only: creates a set list, or replaces an existing one's name and
	// whole running order (`pieceId` repeated, in order). One form for both,
	// so the editor saves everything it shows in one go.
	saveSetList: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const setListId = String(form.get('setListId') ?? '');
		const name = String(form.get('name') ?? '').trim();
		const pieceIds = form.getAll('pieceId').map(String);
		if (!name) return fail(400, { error: m.set_lists_enter_name(), form: 'saveSetList' });

		return runAction('saveSetList', () =>
			backendFetch(
				locals.token,
				setListId ? `/set-lists/${setListId}` : `/groups/${params.id}/set-lists`,
				{ method: setListId ? 'PATCH' : 'POST', body: JSON.stringify({ name, piece_ids: pieceIds }) },
				fetch
			)
		);
	},

	deleteSetList: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		const setListId = String(form.get('setListId') ?? '');
		return runAction('deleteSetList', () =>
			backendFetch(locals.token, `/set-lists/${setListId}`, { method: 'DELETE' }, fetch)
		);
	}
} satisfies Actions;
