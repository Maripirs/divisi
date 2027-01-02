import { describe, expect, it } from 'vitest';
import { adjustedTimingMs, trailOffsetMs, type SungMoment } from './timing';

const MPW = 2400;
const PITCHES = [60, 62, 64, 65, 67, 65, 64, 62, 60, 67, 64, 60];
const notes = PITCHES.map((midi, i) => ({ wholes: i / 4, durationWholes: 1 / 4, midiPitches: [midi] }));

/** Sung `lateMs` behind the notes, `off` semitones out, a frame every 16 ms. */
function sing(lateMs: number, off = 0, count = notes.length): SungMoment[] {
	const out: SungMoment[] = [];
	for (let ms = 0; ms < (count / 4) * MPW; ms += 16) {
		const note = notes[Math.floor((ms / MPW) * 4)];
		out.push({ wholes: (ms + lateMs) / MPW, midi: note.midiPitches[0] + off + 0.15 * Math.sin(ms / 30) });
	}
	return out;
}

describe('trailOffsetMs', () => {
	it('finds a late and an early trail', () => {
		for (const late of [80, 150, 300, 400, -100]) {
			expect(Math.abs(trailOffsetMs(sing(late), notes, MPW, false)! - late)).toBeLessThanOrEqual(10);
		}
	});

	it('says nothing about a trail that fits', () => {
		expect(trailOffsetMs(sing(0), notes, MPW, false)).toBeNull();
		expect(trailOffsetMs(sing(30), notes, MPW, false)).toBeNull();
	});

	it('does not guess from wrong notes or too little singing', () => {
		expect(trailOffsetMs(sing(150, 3.4), notes, MPW, false)).toBeNull();
		expect(trailOffsetMs(sing(150, 0, 3), notes, MPW, false)).toBeNull();
		expect(trailOffsetMs([], notes, MPW, false)).toBeNull();
	});

	it('works an octave away when octaves are accepted', () => {
		expect(trailOffsetMs(sing(200, -12), notes, MPW, true)).toBeCloseTo(200, -1);
		expect(trailOffsetMs(sing(200, -12), notes, MPW, false)).toBeNull();
	});

	it('reads one held note as no evidence', () => {
		const held = [{ wholes: 0, durationWholes: 4, midiPitches: [60] }];
		const sung = Array.from({ length: 400 }, (_, i) => ({ wholes: 0.5 + i / 400, midi: 60 }));
		expect(trailOffsetMs(sung, held, MPW, false)).toBeNull();
	});
});

describe('adjustedTimingMs', () => {
	it('adds the lag to the setting, either way', () => {
		expect(adjustedTimingMs(0, 120, 60)).toBe(120);
		expect(adjustedTimingMs(120, -70, 60)).toBe(50);
	});

	it('stays within what the setting allows', () => {
		expect(adjustedTimingMs(200, 450, 60)).toBe(400);
		expect(adjustedTimingMs(380, 100, 60)).toBeNull();
	});

	it('never takes off more delay than there is', () => {
		expect(adjustedTimingMs(0, -150, 90)).toBe(-90);
		expect(adjustedTimingMs(0, -150, 30)).toBeNull();
		expect(adjustedTimingMs(-90, -60, 90)).toBeNull();
	});
});
