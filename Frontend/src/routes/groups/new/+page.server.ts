import { fail, redirect } from '@sveltejs/kit';
import { backendFetch, BackendApiError } from '$lib/server/backend';
import { m } from '$lib/paraglide/messages';
import { lh } from '$lib/i18n';
import type { Actions, PageServerLoad } from './$types';

/** Groups are only created from `/admin`. Everyone else, signed in or not,
 * gets the request form here. */
export const load: PageServerLoad = async ({ parent }) => {
	const { user } = await parent();
	if (user?.is_superadmin) throw redirect(303, lh('/admin'));
};

export const actions: Actions = {
	default: async ({ request, fetch }) => {
		const form = await request.formData();
		const body = {
			group_name: String(form.get('groupName') ?? '').trim(),
			requester_name: String(form.get('name') ?? '').trim(),
			email: String(form.get('email') ?? '').trim(),
			note: String(form.get('note') ?? '').trim()
		};
		if (!body.group_name || !body.requester_name || !body.email) {
			return fail(400, { error: m.group_request_check_fields() });
		}
		try {
			await backendFetch(null, '/group-requests', { method: 'POST', body: JSON.stringify(body) }, fetch);
		} catch (err) {
			if (!(err instanceof BackendApiError)) throw err;
			const error =
				err.status === 422
					? m.group_request_check_fields()
					: err.status === 429
						? m.group_request_too_many()
						: err.message;
			return fail(err.status, { error });
		}
		return { sent: true };
	}
};
