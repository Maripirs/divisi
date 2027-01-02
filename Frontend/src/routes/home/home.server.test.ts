import { describe, expect, it, vi } from 'vitest';

const backendJson = vi.hoisted(() => vi.fn());
const BackendApiError = vi.hoisted(
	() =>
		class extends Error {
			constructor(public status: number) {
				super();
			}
		}
);
vi.mock('$lib/server/backend', () => ({ backendJson, BackendApiError }));

import { load } from './+page.server';

const group = (id: string, role: 'admin' | 'member') => ({ id, name: id, role, nickname: null });
const setting = (page: string, enabled: boolean) => ({ page, enabled, audience: 'members', min_identity: 'none' });

/** Answers like the Backend: an admin always gets a group's lists, whatever
 * its settings say, and only an admin may read those settings. */
async function homeFor(groups: ReturnType<typeof group>[], settings: Record<string, ReturnType<typeof setting>[]>) {
	backendJson.mockImplementation(async (_token: string, path: string) => {
		if (path === '/groups') return groups;
		const [, , id, ...rest] = path.split('/');
		switch (rest.join('/')) {
			case 'page-settings':
				if (!settings[id]) throw new BackendApiError(403);
				return settings[id];
			case 'homework':
				return [{ id: `hw-${id}`, group_id: id, piece_id: null, due_date: null }];
			case 'responsibilities/dates':
				return [
					{
						id: `date-${id}`,
						date: '2999-01-01T00:00:00Z',
						canceled: false,
						schedules: [{ schedule_name: 'Snacks', roles: [{ status: 'underfilled', signups: [] }] }]
					}
				];
		}
		throw new Error(`unexpected ${path}`);
	});
	const event = { parent: async () => ({ user: { id: 'u1' } }), locals: { token: 't' }, cookies: {}, fetch };
	const { home } = (await load(event as unknown as Parameters<typeof load>[0])) as {
		home: Promise<{ homework: { id: string }[]; responsibilities: { id: string }[] }>;
	};
	const { homework, responsibilities } = await home;
	return { homework: homework.map((h) => h.id), responsibilities: responsibilities.map((r) => r.id) };
}

describe('home load', () => {
	it("leaves out an admin's removed pages, one page and one group at a time", async () => {
		const groups = [group('a', 'admin'), group('b', 'admin'), group('c', 'member')];
		const settings = {
			a: [setting('homework', false), setting('responsibilities', true)],
			b: [setting('homework', true), setting('responsibilities', false)]
		};
		expect(await homeFor(groups, settings)).toEqual({
			homework: ['hw-b', 'hw-c'],
			responsibilities: ['date-a', 'date-c']
		});
	});
});
