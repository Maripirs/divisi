import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetListItemOut } from '$lib/server/backendTypes';
import { filesOf, savedSetLists } from './setLists';

const { sets } = vi.hoisted(() => ({ sets: [] as unknown[] }));
vi.mock('./db', () => ({ dbAll: async () => [...sets], dbDelete: vi.fn(), dbPut: vi.fn() }));
vi.mock('./markSync', () => ({ loadMarks: vi.fn() }));

const saved = (userId: string, id: string, name: string) => ({ userId, setList: { id, name, items: [] } });

describe('savedSetLists', () => {
	beforeEach(() => {
		sets.splice(0, sets.length, saved('a', '1', 'Spring'), saved('b', '1', 'Spring'), saved('b', '2', 'Advent'));
	});

	it("gives a singer their own lists, by name", async () => {
		expect((await savedSetLists('b')).map(({ setList }) => setList.name)).toEqual(['Advent', 'Spring']);
		expect(await savedSetLists('a')).toHaveLength(1);
	});

	it('names a list once when nobody is known to be signed in', async () => {
		expect((await savedSetLists()).map(({ setList }) => setList.id)).toEqual(['2', '1']);
	});
});

describe('filesOf', () => {
	const item = (over: Partial<SetListItemOut>): SetListItemOut => ({
		id: 'i', piece_id: 'p', title: 'T', composer: null, version_id: 'v', has_music: true, has_pdf: true, archived: false, ...over
	});

	it('lists what each piece has, naming the version', () => {
		expect(filesOf([item({}), item({ piece_id: 'q', has_music: false })])).toEqual([
			'/piece/p/pdf?v=v',
			'/piece/p/file?v=v',
			'/piece/q/pdf?v=v'
		]);
	});

	it('skips a piece the group cannot open yet', () => {
		expect(filesOf([item({ version_id: null, has_music: false, has_pdf: false })])).toEqual([]);
	});
});
