// Finds how late (or early) a singer's trail lies against the notes, from
// what they sang: slide the whole trail in time and see where it fits best.
// Covers whatever the platform does not report (Bluetooth above all) without
// a separate calibration. Pure.

import { centsFrom } from '../pitchSession';
import { TIMING_MS } from './singSettings';

export interface SungMoment {
	readonly wholes: number;
	readonly midi: number;
}

interface TargetNote {
	readonly wholes: number;
	readonly durationWholes: number;
	readonly midiPitches: readonly number[];
}

const EARLIEST_MS = -150;
const LATEST_MS = 450;
const STEP_MS = 10;
/** On the note, for this purpose: a wide net, since only time is judged. */
const NEAR_CENTS = 70;
const MIN_MOMENTS = 240;
const MIN_NOTES = 6;
/** The share on the note at the best offset, and its lead over no offset. */
const MIN_FIT = 0.55;
const MIN_GAIN = 0.05;
/** Smaller offsets are not worth a word. */
const MIN_OFFSET_MS = 50;

/** Ms the trail lags the notes (negative: leads), or null when it fits as it
 * is or there is too little to tell. `msPerWhole` is at the sung tempo. */
export function trailOffsetMs(
	sung: readonly SungMoment[],
	notes: readonly TargetNote[],
	msPerWhole: number,
	anyOctave: boolean
): number | null {
	if (sung.length < MIN_MOMENTS || msPerWhole <= 0) return null;
	const pitched = notes.filter((note) => note.midiPitches.length > 0);
	const noteAt = (wholes: number): number => {
		let lo = 0;
		let hi = pitched.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (pitched[mid].wholes <= wholes) lo = mid + 1;
			else hi = mid;
		}
		const note = pitched[lo - 1];
		return note && wholes < note.wholes + note.durationWholes ? lo - 1 : -1;
	};
	const fit = (offsetMs: number, seen?: Set<number>): number => {
		let near = 0;
		for (const { wholes, midi } of sung) {
			const index = noteAt(wholes - offsetMs / msPerWhole);
			if (index < 0) continue;
			if (!pitched[index].midiPitches.some((target) => Math.abs(centsFrom(midi, target, anyOctave)) <= NEAR_CENTS)) continue;
			near++;
			seen?.add(index);
		}
		return near / sung.length;
	};

	const fits: { offset: number; share: number }[] = [];
	for (let offset = EARLIEST_MS; offset <= LATEST_MS; offset += STEP_MS) fits.push({ offset, share: fit(offset) });
	const best = Math.max(...fits.map((one) => one.share));
	if (best < MIN_FIT) return null;
	// Rests around the notes make a flat top: aim for its middle.
	const top = fits.filter((one) => one.share >= best - 0.005);
	const offset = Math.round((top[0].offset + top[top.length - 1].offset) / 2 / STEP_MS) * STEP_MS;
	if (Math.abs(offset) < MIN_OFFSET_MS || fit(offset) - fit(0) < MIN_GAIN) return null;
	const seen = new Set<number>();
	fit(offset, seen);
	return seen.size >= MIN_NOTES ? offset : null;
}

/** The timing setting that puts right a trail measured `lateMs` late, or null
 * when it can't move far enough to matter. `baseMs` is the estimated latency
 * the setting adds to: below minus that, there is no delay left to take off. */
export function adjustedTimingMs(timingMs: number, lateMs: number, baseMs: number): number | null {
	const lowest = Math.max(TIMING_MS.min, -baseMs);
	const next = Math.round(Math.min(TIMING_MS.max, Math.max(lowest, timingMs + lateMs)));
	return Math.abs(next - timingMs) < MIN_OFFSET_MS ? null : next;
}
