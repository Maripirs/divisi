import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarkupMark } from '$lib/api/pieceMarkup';
import type { MarkOp } from './markOps';

// Each `tab()` is a fresh copy of the module over one shared device store and
// one shared Backend, which is what two open tabs are.
const { disk, api } = vi.hoisted(() => ({
	disk: { outbox: new Map<string, unknown>(), marks: new Map<string, unknown>(), sets: new Map<string, unknown>() },
	api: { online: true, sent: [] as string[], refuse: 0 }
}));

vi.mock('./db', () => ({
	dbGet: async (store: keyof typeof disk, key: string) => disk[store].get(key),
	dbAll: async (store: keyof typeof disk) => [...disk[store].keys()].sort().map((key) => disk[store].get(key)),
	dbPut: async (store: keyof typeof disk, key: string, value: unknown) => void disk[store].set(key, value),
	dbDelete: async (store: keyof typeof disk, key: string) => void disk[store].delete(key),
	dbClear: async (store: keyof typeof disk) => disk[store].clear()
}));

vi.mock('$lib/api/pieceMarkup', () => {
	class MarkupApiError extends Error {
		constructor(
			message: string,
			public status: number
		) {
			super(message);
		}
	}
	const answer = async (what: string) => {
		if (!api.online) throw new TypeError('offline');
		if (api.refuse) throw new MarkupApiError('refused', api.refuse);
		api.sent.push(what);
	};
	return {
		MarkupApiError,
		postMark: (mark: MarkupMark) => answer(`create ${mark.id}`),
		updateMark: (_piece: string, id: string) => answer(`update ${id}`),
		deleteMark: (_piece: string, id: string) => answer(`delete ${id}`),
		fetchMarks: async () => {
			if (!api.online) throw new TypeError('offline');
			return [];
		}
	};
});

const mark = (id: string) => ({ id, piece_id: 'piece', scope: 'personal', anchor: null }) as unknown as MarkupMark;
const listeners: (() => void)[] = [];
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function tab(): Promise<typeof import('./markSync')> {
	vi.resetModules();
	return import('./markSync');
}

beforeEach(() => {
	for (const store of Object.values(disk)) store.clear();
	Object.assign(api, { online: true, sent: [], refuse: 0 });
	listeners.length = 0;
	vi.stubGlobal('window', {
		addEventListener: (_type: string, listener: () => void) => listeners.push(listener)
	});
	vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible' });
	vi.stubGlobal('navigator', {});
});

describe('markSync', () => {
	it('sends changes in order and forgets them', async () => {
		const { queueMarkOp } = await tab();
		queueMarkOp('me', 'piece', 'a', { type: 'create', mark: mark('a') });
		queueMarkOp('me', 'piece', 'a', { type: 'delete' });
		await settle();
		expect(api.sent).toEqual(['create a', 'delete a']);
		expect(disk.outbox.size).toBe(0);
	});

	it('keeps what was drawn offline, across a reload, until it is sent', async () => {
		api.online = false;
		(await tab()).queueMarkOp('me', 'piece', 'a', { type: 'create', mark: mark('a') });
		await settle();
		expect(disk.outbox.size).toBe(1);
		listeners.length = 0; // The page is gone, and its listeners with it.

		const { loadMarks } = await tab();
		expect((await loadMarks('me', 'piece', 'personal', 'pdf')).map(({ id }) => id)).toEqual(['a']);
		await settle();
		api.online = true;
		for (const online of listeners) online();
		await settle();
		expect(api.sent).toEqual(['create a']);
		expect(disk.outbox.size).toBe(0);
	});

	it("never sends another user's changes", async () => {
		api.online = false;
		(await tab()).queueMarkOp('someone', 'piece', 'a', { type: 'create', mark: mark('a') });
		await settle();
		api.online = true;
		await (await tab()).startMarkSync('me');
		await settle();
		expect(api.sent).toEqual([]);
		expect(disk.outbox.size).toBe(1);
	});

	it('does not bring back a mark another tab has sent and erased', async () => {
		api.online = false;
		const first = await tab();
		first.queueMarkOp('me', 'piece', 'a', { type: 'create', mark: mark('a') });
		await settle();
		const [wakeFirst] = listeners;
		const second = await tab();
		await second.startMarkSync('me');
		await settle();
		const wakeSecond = listeners[1];

		api.online = true;
		wakeFirst();
		await settle();
		first.queueMarkOp('me', 'piece', 'a', { type: 'delete' });
		await settle();
		wakeSecond();
		await settle();
		expect(api.sent).toEqual(['create a', 'delete a']);
	});

	it('drops a refused change and says so', async () => {
		api.refuse = 403;
		const { queueMarkOp, onMarkRejected } = await tab();
		const refused: MarkOp[] = [];
		onMarkRejected((op) => refused.push(op));
		queueMarkOp('me', 'piece', 'a', { type: 'create', mark: mark('a') });
		await settle();
		expect(refused.map(({ markId }) => markId)).toEqual(['a']);
		expect(disk.outbox.size).toBe(0);
	});
});
