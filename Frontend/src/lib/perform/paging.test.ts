import { describe, expect, it } from 'vitest';
import {
	keyDirection,
	nextStop,
	pageStops,
	placeAt,
	previousStop,
	stopFor,
	stopIndex,
	swipeDirection,
	tapZone,
	type Block
} from './paging';

const lines = (...heights: number[]): Block[] => {
	let top = 0;
	return heights.map((height, i) => ({ top, bottom: (top += height), key: i * 4 }));
};

describe('pageStops', () => {
	it('fits as many whole lines as it can', () => {
		expect(pageStops(lines(300, 300, 300, 300, 300), 700)).toEqual([0, 600, 1200]);
	});

	it('gives one stop per page when a page fills the screen', () => {
		expect(pageStops(lines(1000, 1000, 1000), 1000)).toEqual([0, 1000, 2000]);
	});

	it('steps through a block taller than the screen, ending at its bottom', () => {
		const stops = pageStops(lines(1800, 500), 1000);
		expect(stops).toEqual([0, 800, 1800]);
	});

	it('never skips any of a very tall block', () => {
		const stops = pageStops(lines(5000), 1000);
		expect(stops.at(-1)).toBe(4000);
		for (let i = 1; i < stops.length; i++) expect(stops[i] - stops[i - 1]).toBeLessThan(900);
	});

	it('tolerates rounding, and has nothing to say without a screen', () => {
		expect(pageStops(lines(500.6, 500.6), 1000)).toEqual([0]);
		expect(pageStops(lines(500), 0)).toEqual([]);
		expect(pageStops([], 1000)).toEqual([]);
	});
});

describe('turning', () => {
	const stops = [0, 600, 1200];

	it('moves one stop at a time and stops at the ends', () => {
		expect(nextStop(stops, 0)).toBe(600);
		expect(nextStop(stops, 1199.4)).toBeNull();
		expect(previousStop(stops, 1200)).toBe(600);
		expect(previousStop(stops, 0)).toBeNull();
	});

	it('goes to the nearest stop either way from in between', () => {
		expect(nextStop(stops, 700)).toBe(1200);
		expect(previousStop(stops, 700)).toBe(600);
	});

	it('knows which stop is showing', () => {
		expect(stopIndex(stops, 599.2)).toBe(1);
		expect(stopIndex(stops, 700)).toBe(1);
		expect(stopIndex(stops, 0)).toBe(0);
		expect(stopIndex([], 0)).toBe(0);
	});
});

describe('keeping the place', () => {
	it('finds the same measure after a reflow', () => {
		const before = lines(300, 300, 300, 300);
		const place = placeAt(before, 600)!;
		expect(place).toEqual({ key: 8, fraction: 0 });
		// The same music, now two measures to a line.
		const after = Array.from({ length: 8 }, (_, i) => ({ top: i * 400, bottom: (i + 1) * 400, key: i * 2 }));
		expect(stopFor(after, pageStops(after, 800), place)).toBe(1600);
	});

	it('takes the line that contains the measure when none starts with it', () => {
		const after = [
			{ top: 0, bottom: 300, key: 0 },
			{ top: 300, bottom: 600, key: 6 },
			{ top: 600, bottom: 900, key: 12 }
		];
		expect(stopFor(after, pageStops(after, 300), { key: 8, fraction: 0 })).toBe(300);
	});

	it('keeps to the same half of a page that takes two screens', () => {
		const pages = lines(1800, 1800);
		const stops = pageStops(pages, 1000);
		expect(stopFor(pages, stops, placeAt(pages, 800)!)).toBe(800);
	});
});

describe('input', () => {
	it('splits the screen into turn, controls, turn', () => {
		expect(tapZone(10, 1000)).toBe('previous');
		expect(tapZone(500, 1000)).toBe('toggle');
		expect(tapZone(900, 1000)).toBe('next');
	});

	it('turns forward on a swipe to the left, and leaves scrolling alone', () => {
		expect(swipeDirection(-120, 20)).toBe(1);
		expect(swipeDirection(120, -20)).toBe(-1);
		expect(swipeDirection(-60, 80)).toBe(0);
		expect(swipeDirection(-20, 0)).toBe(0);
	});

	it('understands what page-turn pedals send', () => {
		for (const key of ['ArrowRight', 'ArrowDown', 'PageDown', ' ']) expect(keyDirection(key)).toBe(1);
		for (const key of ['ArrowLeft', 'ArrowUp', 'PageUp']) expect(keyDirection(key)).toBe(-1);
		expect(keyDirection(' ', true)).toBe(-1);
		expect(keyDirection('a')).toBe(0);
	});
});
