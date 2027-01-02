import { error, fail } from '@sveltejs/kit';
import { backendFetch, backendJson, BackendApiError } from '$lib/server/backend';
import { m } from '$lib/paraglide/messages';
import type { Actions, PageServerLoad } from './$types';
import type { AdminAssignment, AdminGroup, GroupRequest, Handover, SetPasswordLink } from './types';

/** The Backend is the gate: it answers 404 to anyone but a superadmin, and
 * that becomes the same page an unknown URL gets. */
export const load: PageServerLoad = async ({ locals, fetch, setHeaders }) => {
	if (!locals.token) throw error(404, 'Not Found');
	setHeaders({ 'cache-control': 'no-store' });
	try {
		const [requests, groups] = await Promise.all([
			backendJson<GroupRequest[]>(locals.token, '/admin/requests', undefined, fetch),
			backendJson<AdminGroup[]>(locals.token, '/admin/groups', undefined, fetch)
		]);
		return { requests, groups };
	} catch (err) {
		if (err instanceof BackendApiError) throw error(err.status, err.status === 404 ? 'Not Found' : err.message);
		throw err;
	}
};

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const id = (form: FormData, key: string) => encodeURIComponent(text(form, key));

/** Runs the Backend call and turns a refusal into a form error, in the
 * visitor's language where `messages` knows the status. `target` says which
 * row the error belongs to. */
async function run<T extends object>(
	target: string,
	messages: Record<number, string>,
	work: () => Promise<T>
) {
	try {
		return { target, ...(await work()) };
	} catch (err) {
		if (err instanceof BackendApiError) return fail(err.status, { target, error: messages[err.status] ?? err.message });
		throw err;
	}
}

function handover(assignment: AdminAssignment, groupName: string): { handover: Handover } {
	const { name, email, link } = assignment;
	return { handover: { name, email, groupName, url: link?.url ?? null } };
}

export const actions: Actions = {
	create: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		const body = {
			name: text(form, 'name'),
			admin_name: text(form, 'adminName'),
			admin_email: text(form, 'adminEmail'),
			request_id: text(form, 'requestId') || null
		};
		return run('create', { 409: m.admin_request_handled(), 422: m.admin_check_fields() }, async () => {
			const created = await backendJson<{ group_name: string; admin: AdminAssignment }>(
				locals.token,
				'/admin/groups',
				{ method: 'POST', body: JSON.stringify(body) },
				fetch
			);
			return handover(created.admin, created.group_name);
		});
	},

	dismiss: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		return run(text(form, 'requestId'), { 409: m.admin_request_handled() }, async () => {
			await backendFetch(locals.token, `/admin/requests/${id(form, 'requestId')}/dismiss`, { method: 'POST' }, fetch);
			return {};
		});
	},

	addAdmin: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		const body = { email: text(form, 'email'), name: text(form, 'name') || null };
		return run(text(form, 'groupId'), { 400: m.admin_name_needed(), 422: m.admin_check_fields() }, async () => {
			const assignment = await backendJson<AdminAssignment>(
				locals.token,
				`/admin/groups/${id(form, 'groupId')}/admins`,
				{ method: 'POST', body: JSON.stringify(body) },
				fetch
			);
			return handover(assignment, text(form, 'groupName'));
		});
	},

	newLink: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		return run(text(form, 'groupId'), { 409: m.admin_already_claimed() }, async () => {
			const link = await backendJson<SetPasswordLink>(
				locals.token,
				`/admin/groups/${id(form, 'groupId')}/admins/${id(form, 'userId')}/set-password-link`,
				{ method: 'POST' },
				fetch
			);
			const result: Handover = {
				name: text(form, 'name'),
				email: text(form, 'email'),
				groupName: text(form, 'groupName'),
				url: link.url
			};
			return { handover: result };
		});
	},

	demote: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		return run(text(form, 'groupId'), { 409: m.admin_last_admin() }, async () => {
			const path = `/admin/groups/${id(form, 'groupId')}/admins/${id(form, 'userId')}/demote`;
			await backendFetch(locals.token, path, { method: 'POST' }, fetch);
			return {};
		});
	},

	remove: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		return run(text(form, 'groupId'), { 409: m.admin_last_admin() }, async () => {
			const path = `/admin/groups/${id(form, 'groupId')}/admins/${id(form, 'userId')}`;
			await backendFetch(locals.token, path, { method: 'DELETE' }, fetch);
			return {};
		});
	},

	deleteGroup: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		// Not trimmed: the Backend compares it exactly.
		const confirm_group_name = String(form.get('confirmName') ?? '');
		return run(text(form, 'groupId'), { 400: m.admin_delete_mismatch() }, async () => {
			await backendFetch(
				locals.token,
				`/admin/groups/${id(form, 'groupId')}/delete`,
				{ method: 'POST', body: JSON.stringify({ confirm_group_name }) },
				fetch
			);
			return { deleted: confirm_group_name };
		});
	}
};
