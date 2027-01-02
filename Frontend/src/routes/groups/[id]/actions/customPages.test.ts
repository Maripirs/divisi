import { beforeEach, describe, expect, it, vi } from 'vitest';

const { backendFetch, backendJson } = vi.hoisted(() => ({ backendFetch: vi.fn(), backendJson: vi.fn() }));
vi.mock('$lib/server/backend', () => ({ backendFetch, backendJson, BackendApiError: class extends Error {} }));

import { customPageActions } from './customPages';

type Action = keyof typeof customPageActions;

function run(action: Action, fields: Record<string, string>) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	const event = { request: new Request('http://x/', { method: 'POST', body }), locals: { token: 't' }, params: { id: 'g1' }, fetch };
	return customPageActions[action](event as unknown as Parameters<(typeof customPageActions)[Action]>[0]);
}

describe('custom page actions', () => {
	beforeEach(() => {
		backendFetch.mockReset();
		backendJson.mockReset();
	});

	it('creating a page answers with its slug, so the strip can open it', async () => {
		backendJson.mockResolvedValue({ slug: 'picnic' });
		expect(await run('createCustomPage', { title: 'Picnic' })).toMatchObject({ success: true, slug: 'picnic' });
	});

	it('reordering pages sends the whole new order', async () => {
		await run('reorderCustomPages', { pageIds: 'p2,p1' });
		const [, url, init] = backendFetch.mock.calls[0];
		expect([url, init.method, JSON.parse(init.body)]).toEqual([
			'/groups/g1/custom-pages/order',
			'PUT',
			{ page_ids: ['p2', 'p1'] }
		]);
	});

	// A made-up type and config: these actions must not know the real ones.
	it.each<[Action, Record<string, string>, string, string, unknown]>([
		['renameCustomPage', { title: 'Tour' }, 'PATCH', '', { title: 'Tour' }],
		['deleteCustomPage', { removeResponses: '4' }, 'DELETE', '?remove_responses=4', undefined],
		['addBlock', { type: 'counter', config: '{"start":3}' }, 'POST', '/blocks', { type: 'counter', config: { start: 3 } }],
		['updateBlock', { blockId: 'b1', config: '{"start":4}' }, 'PATCH', '/blocks/b1', { config: { start: 4 }, remove_responses: 0 }],
		['deleteBlock', { blockId: '../x' }, 'DELETE', '/blocks/..%2Fx?remove_responses=0', undefined],
		['reorderBlocks', { blockIds: 'b2,b1' }, 'PUT', '/blocks/order', { block_ids: ['b2', 'b1'] }]
	])('%s writes to its page', async (action, fields, method, path, body) => {
		await run(action, { pageId: 'p1', ...fields });
		const [, url, init] = backendFetch.mock.calls[0];
		expect([url, init.method]).toEqual([`/groups/g1/custom-pages/p1${path}`, method]);
		expect(init.body && JSON.parse(init.body)).toEqual(body);
	});
});
