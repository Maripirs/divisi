import { describe, expect, it } from 'vitest';
import {
	barSelectionFor,
	barSpan,
	clampBarSelection,
	measureIndexForNumber,
	measureNumberAt,
	nextBarRange,
	nextBarSelection,
	stepBarSelection
} from './barRange';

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

describe('nextBarSelection (Bars mode)', () => {
	it('selects one bar, extends on a second tap, starts over on the third', () => {
		const one = nextBarSelection(null, 4);
		expect(one).toEqual({ anchor: 4, end: 4, extended: false });
		const range = nextBarSelection(one, 1);
		expect(range).toEqual({ anchor: 4, end: 1, extended: true });
		expect(barSpan(range)).toEqual({ start: 1, end: 4 });
		expect(nextBarSelection(range, 7)).toEqual({ anchor: 7, end: 7, extended: false });
	});

	it('a second tap on the same bar keeps it', () => {
		const one = nextBarSelection(null, 4);
		expect(nextBarSelection(one, 4)).toBe(one);
	});

	it('Shift+tap always stretches from the anchor', () => {
		const range = nextBarSelection(nextBarSelection(null, 4), 6);
		expect(nextBarSelection(range, 9, true)).toEqual({ anchor: 4, end: 9, extended: true });
		expect(nextBarSelection(null, 3, true)).toEqual({ anchor: 3, end: 3, extended: false });
	});
});

describe('stepBarSelection', () => {
	it('moves one bar, collapsing a range past its edge, clamped', () => {
		const one = { anchor: 3, end: 3, extended: false };
		expect(stepBarSelection(one, 1, false, 10)).toEqual({ anchor: 4, end: 4, extended: false });
		expect(stepBarSelection({ anchor: 0, end: 0, extended: false }, -1, false, 10).anchor).toBe(0);
		const range = { anchor: 5, end: 2, extended: true };
		expect(stepBarSelection(range, -1, false, 10)).toEqual({ anchor: 1, end: 1, extended: false });
		expect(stepBarSelection(range, 1, false, 10)).toEqual({ anchor: 6, end: 6, extended: false });
	});

	it('Shift moves the far end from the anchor', () => {
		const one = { anchor: 3, end: 3, extended: false };
		const grown = stepBarSelection(one, 1, true, 10);
		expect(grown).toEqual({ anchor: 3, end: 4, extended: true });
		expect(stepBarSelection(grown, -1, true, 10)).toEqual({ anchor: 3, end: 3, extended: false });
		expect(stepBarSelection({ anchor: 9, end: 9, extended: false }, 1, true, 10).end).toBe(9);
	});
});

describe('clampBarSelection', () => {
	it('keeps both ends inside the score and drops a range that collapsed', () => {
		expect(clampBarSelection({ anchor: 2, end: 8, extended: true }, 5)).toEqual({ anchor: 2, end: 4, extended: true });
		expect(clampBarSelection({ anchor: 6, end: 9, extended: true }, 5)).toEqual({ anchor: 4, end: 4, extended: false });
		expect(clampBarSelection({ anchor: 1, end: 1, extended: false }, 5)).toEqual({ anchor: 1, end: 1, extended: false });
		expect(clampBarSelection({ anchor: 0, end: 0, extended: false }, 0)).toBeNull();
	});
});

describe('barSelectionFor', () => {
	it('selects what a bar tool left: one bar, or a finished range', () => {
		expect(barSelectionFor(3, 3, 10)).toEqual({ anchor: 3, end: 3, extended: false });
		// Inserted bars: a range, so the next plain tap starts over.
		const inserted = barSelectionFor(3, 5, 10);
		expect(inserted).toEqual({ anchor: 3, end: 5, extended: true });
		expect(nextBarSelection(inserted, 7)).toEqual({ anchor: 7, end: 7, extended: false });
		// The bar after a delete of the last bars is past the end: clamped.
		expect(barSelectionFor(9, 9, 9)).toEqual({ anchor: 8, end: 8, extended: false });
	});
});
