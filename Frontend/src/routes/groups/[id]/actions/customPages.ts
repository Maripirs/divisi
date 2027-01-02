import { fail } from '@sveltejs/kit';
import { BackendApiError, backendFetch, backendJson } from '$lib/server/backend';
import type { CustomPageOut } from '$lib/server/backendTypes';
import type { Actions } from '../$types';
import { runAction } from './_shared';

type ActionEvent = { request: Request; locals: App.Locals; fetch: typeof fetch; params: { id: string } };

/** One write on a page named by the form's `pageId`. `target` gives the path
 * under that page and the JSON body. */
async function pageWrite(
	{ request, locals, fetch, params }: ActionEvent,
	name: string,
	method: string,
	target: (form: FormData) => { path?: string; body?: unknown }
) {
	const form = await request.formData();
	const { path = '', body } = target(form);
	const pageId = encodeURIComponent(String(form.get('pageId') ?? ''));
	return runAction(name, () =>
		backendFetch(
			locals.token,
			`/groups/${params.id}/custom-pages/${pageId}${path}`,
			{ method, body: body === undefined ? undefined : JSON.stringify(body) },
			fetch
		)
	);
}

const blockPath = (form: FormData) => `/blocks/${encodeURIComponent(String(form.get('blockId') ?? ''))}`;

/** How many of people's answers the admin agreed to lose, see the Backend's
 * `block_responses.py`. */
const removeResponses = (form: FormData) => Number(form.get('removeResponses')) || 0;
const removeQuery = (form: FormData) => `?remove_responses=${removeResponses(form)}`;

/** A block's `config` travels as JSON: its shape is the block type's own
 * business, and the Backend validates it. */
const config = (form: FormData): unknown => JSON.parse(String(form.get('config') ?? '{}'));

/** Custom pages and their blocks (M9), all admin-only. Nothing here knows
 * one block type from another. */
export const customPageActions = {
	// Not `runAction`: the new page is opened by its slug.
	createCustomPage: async ({ request, locals, fetch, params }) => {
		const title = String((await request.formData()).get('title') ?? '');
		try {
			const page = await backendJson<CustomPageOut>(
				locals.token,
				`/groups/${params.id}/custom-pages`,
				{ method: 'POST', body: JSON.stringify({ title }) },
				fetch
			);
			return { success: true, form: 'createCustomPage', slug: page.slug };
		} catch (err) {
			if (err instanceof BackendApiError) return fail(err.status, { error: err.message, form: 'createCustomPage' });
			throw err;
		}
	},
	// `pageIds` is the whole new order, comma separated, like `reorderBlocks`.
	reorderCustomPages: async ({ request, locals, fetch, params }) => {
		const pageIds = String((await request.formData()).get('pageIds') ?? '').split(',');
		return runAction('reorderCustomPages', () =>
			backendFetch(
				locals.token,
				`/groups/${params.id}/custom-pages/order`,
				{ method: 'PUT', body: JSON.stringify({ page_ids: pageIds }) },
				fetch
			)
		);
	},
	renameCustomPage: (event) =>
		pageWrite(event, 'renameCustomPage', 'PATCH', (form) => ({ body: { title: String(form.get('title') ?? '') } })),
	deleteCustomPage: (event) => pageWrite(event, 'deleteCustomPage', 'DELETE', (form) => ({ path: removeQuery(form) })),
	addBlock: (event) =>
		pageWrite(event, 'addBlock', 'POST', (form) => ({
			path: '/blocks',
			body: { type: String(form.get('type') ?? ''), config: config(form) }
		})),
	updateBlock: (event) =>
		pageWrite(event, 'updateBlock', 'PATCH', (form) => ({
			path: blockPath(form),
			body: { config: config(form), remove_responses: removeResponses(form) }
		})),
	deleteBlock: (event) => pageWrite(event, 'deleteBlock', 'DELETE', (form) => ({ path: blockPath(form) + removeQuery(form) })),
	// `blockIds` is the whole new order, comma separated. The Backend refuses
	// it if the page's blocks have changed since.
	reorderBlocks: (event) =>
		pageWrite(event, 'reorderBlocks', 'PUT', (form) => ({
			path: '/blocks/order',
			body: { block_ids: String(form.get('blockIds') ?? '').split(',') }
		}))
} satisfies Actions;
