import { describe, expect, it } from 'vitest';
import {
	calibrationToStore,
	defaultPlayheadMs,
	parseCalibration,
	parseSettings,
	resolveCalibration,
	settingsToStore
} from './singSettings';

describe('sing settings', () => {
	it('holds the playhead back for the bridge, not for direct output', () => {
		expect(defaultPlayheadMs(false)).toBe(-300);
		expect(defaultPlayheadMs(true)).toBe(0);
		expect(parseSettings(null, false).playheadMs).toBe(-300);
		expect(parseSettings(null, true).playheadMs).toBe(0);
		expect(parseSettings('{not json', true).playheadMs).toBe(0);
	});

	it('lets a stored Playhead win over either default', () => {
		const raw = JSON.stringify({ playheadMs: -120 });
		expect(parseSettings(raw, false).playheadMs).toBe(-120);
		expect(parseSettings(raw, true).playheadMs).toBe(-120);
		// Out of range: back to the route's default.
		expect(parseSettings(JSON.stringify({ playheadMs: -900 }), true).playheadMs).toBe(0);
	});

	it('stores the Playhead only when it differs from the route default', () => {
		const direct = parseSettings(null, true);
		const kept = JSON.parse(settingsToStore({ ...direct, guide: 0.2 }, true));
		expect(kept.guide).toBe(0.2);
		expect('playheadMs' in kept).toBe(false);
		// So the same browser on the bridge still gets the bridge's default.
		expect(parseSettings(settingsToStore({ ...direct, guide: 0.2 }, true), false).playheadMs).toBe(-300);

		expect(JSON.parse(settingsToStore({ ...direct, playheadMs: -300 }, true)).playheadMs).toBe(-300);
		expect('playheadMs' in JSON.parse(settingsToStore(parseSettings(null, false), false))).toBe(false);
	});

	it('reads a stored -300 Playhead as not set on direct output', () => {
		// The universal default until 2026-12-28: desktops have it stored
		// without anyone choosing it.
		const raw = JSON.stringify({ playheadMs: -300, guide: 0.3 });
		expect(parseSettings(raw, true).playheadMs).toBe(0);
		expect(parseSettings(raw, true).guide).toBe(0.3);
		expect(resolveCalibration(parseCalibration(raw), true).playheadMs).toBe(0);
		// The bridge's own default anyway, and other values still count.
		expect(parseSettings(raw, false).playheadMs).toBe(-300);
		expect(parseSettings(JSON.stringify({ playheadMs: -290 }), true).playheadMs).toBe(-290);
		// The next save on direct output drops it.
		expect('playheadMs' in JSON.parse(settingsToStore(parseSettings(raw, true), true))).toBe(false);
	});
});

describe('sing calibration', () => {
	it('reads what is set and leaves the rest to the defaults', () => {
		expect(parseCalibration(null)).toEqual({ timingMs: null, playheadMs: null });
		expect(parseCalibration('{not json')).toEqual({ timingMs: null, playheadMs: null });
		expect(parseCalibration(JSON.stringify({ timingMs: 900, playheadMs: -120 }))).toEqual({ timingMs: null, playheadMs: -120 });
		expect(resolveCalibration({ timingMs: null, playheadMs: null }, false)).toEqual({ timingMs: 0, playheadMs: -300 });
		expect(resolveCalibration({ timingMs: 40, playheadMs: null }, true)).toEqual({ timingMs: 40, playheadMs: 0 });
	});

	it('changes only the calibration and keeps the other settings', () => {
		const raw = JSON.stringify({ guide: 0.2, strictness: 'hard' });
		const next = JSON.parse(calibrationToStore(raw, { playheadMs: -150, timingMs: 30 }, true));
		expect(next).toEqual({ guide: 0.2, strictness: 'hard', playheadMs: -150, timingMs: 30 });
		// The route's default is not stored, so it keeps following the route.
		expect('playheadMs' in JSON.parse(calibrationToStore(raw, { playheadMs: 0 }, true))).toBe(false);
		expect('playheadMs' in JSON.parse(calibrationToStore(raw, { playheadMs: -300 }, false))).toBe(false);
		expect(JSON.parse(calibrationToStore(raw, { playheadMs: -300 }, true)).playheadMs).toBe(-300);
	});

	it('resets to the defaults, leaving the other settings alone', () => {
		const raw = JSON.stringify({ guide: 0.2, playheadMs: -150, timingMs: 30 });
		const reset = calibrationToStore(raw, { timingMs: null, playheadMs: null }, true);
		expect(JSON.parse(reset)).toEqual({ guide: 0.2 });
		expect(parseSettings(reset, true)).toMatchObject({ guide: 0.2, timingMs: 0, playheadMs: 0 });
		expect(parseSettings(reset, false).playheadMs).toBe(-300);
		// Corrupt storage resets to an empty object rather than throwing.
		expect(JSON.parse(calibrationToStore('{oops', { timingMs: null }, true))).toEqual({});
	});
});
