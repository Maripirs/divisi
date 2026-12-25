import { describe, expect, it } from 'vitest';
import { pageStartsFromBreaks, pdfPageForBar } from './pdfPageForBar';

describe('pageStartsFromBreaks', () => {
	it('starts at bar 0, sorted, without repeats or a break at bar 0', () => {
		expect(pageStartsFromBreaks([12, 4, 0, 12])).toEqual([0, 4, 12]);
		expect(pageStartsFromBreaks([])).toEqual([0]);
	});
});

describe('pdfPageForBar', () => {
	it('uses the page breaks when they make as many pages as the PDF has', () => {
		// Pages start at bars 0, 10, 25.
		expect(pdfPageForBar(0, 40, 3, [10, 25])).toBe(1);
		expect(pdfPageForBar(9, 40, 3, [10, 25])).toBe(1);
		expect(pdfPageForBar(10, 40, 3, [10, 25])).toBe(2);
		expect(pdfPageForBar(39, 40, 3, [10, 25])).toBe(3);
	});

	it('falls back to the bar share of the piece when the breaks disagree with the PDF', () => {
		// Breaks say 3 pages, the scan has 4.
		expect(pdfPageForBar(0, 40, 4, [10, 25])).toBe(1);
		expect(pdfPageForBar(10, 40, 4, [10, 25])).toBe(2);
		expect(pdfPageForBar(20, 40, 4, [10, 25])).toBe(3);
		expect(pdfPageForBar(39, 40, 4, [10, 25])).toBe(4);
		// No breaks at all.
		expect(pdfPageForBar(149, 150, 20)).toBe(20);
		expect(pdfPageForBar(75, 150, 20)).toBe(11);
	});

	it('clamps the bar, and ignores breaks past the last bar', () => {
		expect(pdfPageForBar(-3, 40, 4)).toBe(1);
		expect(pdfPageForBar(99, 40, 4)).toBe(4);
		expect(pdfPageForBar(30, 40, 2, [20, 60])).toBe(2);
	});

	it('is null with no pages or no bars', () => {
		expect(pdfPageForBar(3, 40, 0)).toBeNull();
		expect(pdfPageForBar(3, 0, 4)).toBeNull();
		expect(pdfPageForBar(Number.NaN, 40, 4)).toBeNull();
	});
});
