import { describe, expect, it } from 'vitest';
import { barFromLabel, parseCleanupReport } from './cleanupReport';

// The shape `Backend/app/omr/cleanup.py` writes.
const REPORT = {
	ok: true,
	error: null,
	needs_review: true,
	raw_musicxml: 'score.raw.musicxml',
	low_confidence_systems: [
		{ system: 7, first_measure: '31', last_measure: '35', staves: 2, lanes: 4 },
		{ system: 3, first_measure: '12', last_measure: '16', staves: 3, lanes: 4 }
	],
	link: { changed: true, parts: [], notes: [] },
	clefs: { changes: [], kept: [] }
};

describe('barFromLabel', () => {
	it('reads the leading bar number', () => {
		expect(barFromLabel('12')).toBe(12);
		expect(barFromLabel('12a')).toBe(12);
	});

	it('is null for a label with no number first', () => {
		expect(barFromLabel('X1')).toBeNull();
		expect(barFromLabel('')).toBeNull();
	});
});

describe('parseCleanupReport', () => {
	it('lists the low-confidence systems in score order', () => {
		const summary = parseCleanupReport(REPORT);
		expect(summary?.ok).toBe(true);
		expect(summary?.error).toBeNull();
		expect(summary?.systems).toEqual([
			{ system: 3, firstLabel: '12', lastLabel: '16', firstBar: 12, lastBar: 16, staves: 3, lanes: 4 },
			{ system: 7, firstLabel: '31', lastLabel: '35', firstBar: 31, lastBar: 35, staves: 2, lanes: 4 }
		]);
	});

	it('keeps a system whose labels are not numbers, without bars to jump to', () => {
		const summary = parseCleanupReport({
			ok: true,
			low_confidence_systems: [{ system: 1, first_measure: 'X1', last_measure: 'X2', staves: 1, lanes: 2 }]
		});
		expect(summary?.systems[0]).toMatchObject({ firstLabel: 'X1', firstBar: null, lastBar: null });
	});

	it('never ends a range before it starts', () => {
		const summary = parseCleanupReport({
			ok: true,
			low_confidence_systems: [{ system: 2, first_measure: '9', last_measure: '4', staves: 1, lanes: 2 }]
		});
		expect(summary?.systems[0]).toMatchObject({ firstBar: 9, lastBar: 9 });
	});

	it('reports a cleanup that failed', () => {
		const summary = parseCleanupReport({ ok: false, error: 'boom', needs_review: true, low_confidence_systems: [] });
		expect(summary).toEqual({ ok: false, error: 'boom', systems: [] });
	});

	it('skips malformed rows', () => {
		const summary = parseCleanupReport({
			ok: true,
			low_confidence_systems: [null, 'x', { system: 0, first_measure: '1' }, { system: 4 }, { system: 5, first_measure: 20 }]
		});
		expect(summary?.systems).toEqual([
			{ system: 5, firstLabel: '20', lastLabel: '20', firstBar: 20, lastBar: 20, staves: 0, lanes: 0 }
		]);
	});

	it('is null for something that is not a report', () => {
		expect(parseCleanupReport(null)).toBeNull();
		expect(parseCleanupReport({ detail: 'Not found' })).toBeNull();
		expect(parseCleanupReport('ok')).toBeNull();
	});
});
