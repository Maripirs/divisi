import { beforeEach, describe, expect, it, vi } from 'vitest';

const backendFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/backend', () => ({ backendFetch, backendJson: vi.fn(), BackendApiError: class extends Error {} }));

import { groupActions } from './group';

type PageAction = 'updatePageSettings' | 'addPage' | 'removePage';

async function sentPages(action: PageAction, fields: Record<string, string>) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	const event = { request: new Request('http://x/', { method: 'POST', body }), locals: { token: 't' }, params: { id: 'g1' }, fetch };
	await groupActions[action](event as unknown as Parameters<(typeof groupActions)[PageAction]>[0]);
	const [, path, init] = backendFetch.mock.calls[0];
	expect(path).toBe('/groups/g1/page-settings');
	return JSON.parse(init.body).pages;
}

describe('page settings actions', () => {
	beforeEach(() => backendFetch.mockReset());

	it('an audience save never says whether a page is on, except for About', async () => {
		expect(await sentPages('updatePageSettings', { audience_homework: 'everyone', audience_about: 'members' })).toEqual([
			{ page: 'homework', audience: 'everyone' },
			{ page: 'about', audience: 'members', enabled: true }
		]);
	});

	it('adding or removing a page leaves its audience out', async () => {
		expect(await sentPages('addPage', { page: 'teams' })).toEqual([{ page: 'teams', enabled: true }]);
		backendFetch.mockReset();
		expect(await sentPages('removePage', { page: 'teams' })).toEqual([{ page: 'teams', enabled: false }]);
	});
});
