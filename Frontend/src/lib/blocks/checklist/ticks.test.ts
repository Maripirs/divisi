import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readTicks, saveTicks } from './ticks';

describe('checklist ticks', () => {
	let store: Map<string, string>;
	beforeEach(() => {
		store = new Map();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => void store.set(k, v),
			removeItem: (k: string) => void store.delete(k)
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it('are kept per group and block', () => {
		expect(saveTicks('g1', 'b1', new Set(['i1', 'i2']))).toBe(true);
		expect(readTicks('g1', 'b1')).toEqual(new Set(['i1', 'i2']));
		expect(readTicks('g1', 'b2').size).toBe(0);
		expect(readTicks('g2', 'b1').size).toBe(0);
	});

	it('clearing leaves nothing behind', () => {
		saveTicks('g1', 'b1', new Set(['i1']));
		saveTicks('g1', 'b1', new Set());
		expect(store.size).toBe(0);
	});

	it('read junk as no ticks', () => {
		for (const junk of ['{', '{"a":1}', 'null', '[1,null]']) {
			store.set('divisi:ticks:g1:b1', junk);
			expect(readTicks('g1', 'b1').size).toBe(0);
		}
	});

	it('survive storage that is missing, blocked or full', () => {
		vi.stubGlobal('localStorage', undefined);
		expect(readTicks('g1', 'b1').size).toBe(0);
		expect(saveTicks('g1', 'b1', new Set(['i1']))).toBe(false);
		const blocked = () => {
			throw new Error('QuotaExceededError');
		};
		vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
		expect(readTicks('g1', 'b1').size).toBe(0);
		expect(saveTicks('g1', 'b1', new Set(['i1']))).toBe(false);
	});
});
