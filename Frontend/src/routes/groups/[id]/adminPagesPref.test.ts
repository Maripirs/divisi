import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readOnlyActivePages, writeOnlyActivePages } from './adminPagesPref';

// Same Map-backed Web Storage shim as `carpoolOwnership.test.ts` /
// `localProfile.test.ts`.
beforeEach(() => {
	const store = new Map<string, string>();
	globalThis.localStorage = {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k),
		clear: () => store.clear(),
		key: (i: number) => [...store.keys()][i] ?? null,
		get length() {
			return store.size;
		}
	} as Storage;
});

afterEach(() => {
	// @ts-expect-error: removing the shim so other tests see a storage-less env.
	delete globalThis.localStorage;
});

describe('adminPagesPref', () => {
	it('defaults to off and remembers the choice per group', () => {
		expect(readOnlyActivePages('g1')).toBe(false);
		writeOnlyActivePages('g1', true);
		expect(readOnlyActivePages('g1')).toBe(true);
		expect(readOnlyActivePages('g2')).toBe(false);
		writeOnlyActivePages('g1', false);
		expect(readOnlyActivePages('g1')).toBe(false);
	});

	it('reads as off, and never throws, when storage is missing or throws', () => {
		// @ts-expect-error: simulating SSR / no storage.
		delete globalThis.localStorage;
		expect(readOnlyActivePages('g1')).toBe(false);
		expect(() => writeOnlyActivePages('g1', true)).not.toThrow();

		globalThis.localStorage = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			},
			removeItem: () => {
				throw new Error('blocked');
			}
		} as unknown as Storage;
		expect(readOnlyActivePages('g1')).toBe(false);
		expect(() => writeOnlyActivePages('g1', true)).not.toThrow();
		expect(() => writeOnlyActivePages('g1', false)).not.toThrow();
	});
});
