import { describe, expect, it } from 'vitest';
import { parseCleanupReport } from './cleanupReport';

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

describe('parseCleanupReport', () => {
	it('lists the low-confidence systems in score order', () => {
		const summary = parseCleanupReport(REPORT);
		expect(summary?.ok).toBe(true);
		expect(summary?.error).toBeNull();
		expect(summary?.systems).toEqual([
			{ system: 3, firstLabel: '12', lastLabel: '16', staves: 3, lanes: 4 },
			{ system: 7, firstLabel: '31', lastLabel: '35', staves: 2, lanes: 4 }
		]);
	});

	it('keeps a system whose labels are not numbers', () => {
		const summary = parseCleanupReport({
			ok: true,
			low_confidence_systems: [{ system: 1, first_measure: 'X1', last_measure: 'X2', staves: 1, lanes: 2 }]
		});
		expect(summary?.systems[0]).toMatchObject({ firstLabel: 'X1', lastLabel: 'X2' });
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
			{ system: 5, firstLabel: '20', lastLabel: '20', staves: 0, lanes: 0 }
		]);
	});

	it('is null for something that is not a report', () => {
		expect(parseCleanupReport(null)).toBeNull();
		expect(parseCleanupReport({ detail: 'Not found' })).toBeNull();
		expect(parseCleanupReport('ok')).toBeNull();
	});
});
