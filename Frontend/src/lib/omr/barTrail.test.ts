// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { anchorSystem, measureLabels, spanNow, startTrail, trailDelete, trailInsert } from './barTrail';

describe('measureLabels', () => {
	it('reads the first part, pickup and lettered bars included', () => {
		const xml = `<?xml version="1.0"?><score-partwise><part id="P1">
			<measure number="0" implicit="yes"/><measure number="1"/><measure number="1a"/>
		</part><part id="P2"><measure number="9"/></part></score-partwise>`;
		expect(measureLabels(xml)).toEqual(['0', '1', '1a']);
	});

	it('is empty for something else', () => {
		expect(measureLabels('<score-timewise/>')).toEqual([]);
	});
});

describe('anchorSystem', () => {
	const labels = ['1', '2', '3', '4', '5', '6'];

	it('finds the system by its labels', () => {
		expect(anchorSystem(labels, '3', '5')).toEqual({ first: 2, last: 4 });
		expect(anchorSystem(labels, '6', '6')).toEqual({ first: 5, last: 5 });
	});

	it('keeps the first bar when the last label is missing, null without the first', () => {
		expect(anchorSystem(labels, '2', '99')).toEqual({ first: 1, last: 1 });
		expect(anchorSystem(labels, 'X1', '3')).toBeNull();
	});

	it('looks for the last label from the first one on', () => {
		expect(anchorSystem(['1', '2', '1', '2'], '1', '1')).toEqual({ first: 0, last: 0 });
		expect(anchorSystem(['3', '1', '2', '3'], '1', '3')).toEqual({ first: 1, last: 3 });
	});
});

describe('the trail', () => {
	const system = { first: 4, last: 6 };

	it('leaves the bars alone with no edits', () => {
		expect(spanNow(null, system)).toEqual({ start: 4, end: 6 });
		expect(spanNow(startTrail(10), system)).toEqual({ start: 4, end: 6 });
	});

	it('moves on with bars inserted before the system', () => {
		// Two bars at index 1 (after the first bar).
		expect(spanNow(trailInsert(startTrail(10), 1, 2), system)).toEqual({ start: 6, end: 8 });
		// Right before the system's first bar.
		expect(spanNow(trailInsert(startTrail(10), 4, 1), system)).toEqual({ start: 5, end: 7 });
	});

	it('stays put with bars inserted after it, and grows with bars inside it', () => {
		expect(spanNow(trailInsert(startTrail(10), 7, 3), system)).toEqual({ start: 4, end: 6 });
		expect(spanNow(trailInsert(startTrail(10), 5, 2), system)).toEqual({ start: 4, end: 8 });
	});

	it('moves back with bars deleted before it, shrinks with its own deleted', () => {
		expect(spanNow(trailDelete(startTrail(10), 0, 1), system)).toEqual({ start: 2, end: 4 });
		expect(spanNow(trailDelete(startTrail(10), 3, 4), system)).toEqual({ start: 3, end: 4 });
		expect(spanNow(trailDelete(startTrail(10), 6, 9), system)).toEqual({ start: 4, end: 5 });
	});

	it('is gone once all its bars are deleted', () => {
		expect(spanNow(trailDelete(startTrail(10), 3, 7), system)).toBeNull();
	});

	it('follows a run of edits', () => {
		let trail = startTrail(10);
		trail = trailInsert(trail, 0, 3); // 3 bars before bar 1
		trail = trailDelete(trail, 3, 3); // the old first bar
		trail = trailInsert(trail, 8, 1); // inside the system (now at 6..8)
		expect(trail).toEqual([null, 3, 4, 5, 6, 7, 9, 10, 11, 12]);
		expect(spanNow(trail, system)).toEqual({ start: 6, end: 9 });
	});
});
