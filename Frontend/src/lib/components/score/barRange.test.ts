import { describe, expect, it } from 'vitest';
import { measureIndexForNumber, measureNumberAt, nextBarRange } from './barRange';

describe('nextBarRange', () => {
	it('starts a range on the first tap and ends it on the second', () => {
		const first = nextBarRange({ start: null, end: null }, 5);
		expect(first).toEqual({ start: 5, end: null });
		expect(nextBarRange(first, 9)).toEqual({ start: 5, end: 9 });
	});

	it('swaps a second tap that lands before the start', () => {
		expect(nextBarRange({ start: 9, end: null }, 5)).toEqual({ start: 5, end: 9 });
	});

	it('a tap after a complete range starts a new one', () => {
		expect(nextBarRange({ start: 5, end: 9 }, 2)).toEqual({ start: 2, end: null });
	});

	it('a single bar is a range too', () => {
		expect(nextBarRange({ start: 4, end: null }, 4)).toEqual({ start: 4, end: 4 });
	});
});

describe('measure numbers and indices', () => {
	// A pickup bar printed "0", then 1, 2, and one unnumbered bar.
	const measures = [
		{ index: 0, number: '0' },
		{ index: 1, number: '1' },
		{ index: 2, number: '2' },
		{ index: 3, number: undefined }
	];

	it('reads the printed number, falling back to index + 1', () => {
		expect(measureNumberAt(measures, 0)).toBe(0);
		expect(measureNumberAt(measures, 2)).toBe(2);
		expect(measureNumberAt(measures, 3)).toBe(4);
		expect(measureNumberAt(measures, 10)).toBe(11);
	});

	it('finds the index of a printed bar, clamping a bar it cannot find', () => {
		expect(measureIndexForNumber(measures, 0)).toBe(0);
		expect(measureIndexForNumber(measures, 2)).toBe(2);
		expect(measureIndexForNumber(measures, 4)).toBe(3);
		expect(measureIndexForNumber(measures, 99)).toBe(3);
		expect(measureIndexForNumber([], 3)).toBe(0);
	});
});
