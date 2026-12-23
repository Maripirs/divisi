import { describe, expect, it } from 'vitest';
import { midiToFrequency } from '$lib/audio/pitch/notes';
import type { PitchFrame } from './pitchSession';
import type { PracticeStep } from './stepSequence';
import { NoteScorer, scoreNotes, timedNotesFromSteps, type NoteScore, type TimedNote } from './noteScorer';

const C4 = 60;
const D4 = 62;
const E4 = 64;
const G4 = 67;

/** Roughly the mic tracker's rate: one frame per animation frame at 60 Hz. */
const FRAME_MS = 1000 / 60;

/** A frame singing `midi` (fractional for detuning), confident. */
function sung(timeMs: number, midi: number, confidence = 0.95): PitchFrame {
	return { timeMs, frequency: midiToFrequency(midi), confidence };
}

function silent(timeMs: number): PitchFrame {
	return { timeMs, frequency: null, confidence: 0 };
}

/** A frame stream from `fromMs` to `toMs` at the tracker's rate, each frame
 * built by `at` from its time. */
function stream(fromMs: number, toMs: number, at: (t: number) => PitchFrame): PitchFrame[] {
	const frames: PitchFrame[] = [];
	for (let t = fromMs; t < toMs; t += FRAME_MS) frames.push(at(t));
	return frames;
}

function note(startMs: number, durationMs: number, ...midiPitches: number[]): TimedNote {
	return { noteIds: [`n${startMs}`], startMs, durationMs, midiPitches };
}

/** Scores one note sung by `at` over [0, end + 200 ms). */
function scoreOne(n: TimedNote, at: (t: number) => PitchFrame, settings = {}): NoteScore {
	const results = scoreNotes([n], stream(0, n.startMs + n.durationMs + 200, at), settings);
	expect(results).toHaveLength(1);
	return results[0];
}

describe('scoreNotes: pitch', () => {
	it('in tune is green with full coverage', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, C4));
		expect(r.verdict).toBe('green');
		expect(r.coverage).toBe(1);
		expect(r.voicedFraction).toBe(1);
		expect(r.medianCents).toBeCloseTo(0, 6);
		expect(r.targetMidi).toBe(C4);
	});

	it('consistently 40 cents flat is amber, median reported', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, C4 - 0.4));
		expect(r.verdict).toBe('amber');
		expect(r.coverage).toBe(0);
		expect(r.medianCents).toBeCloseTo(-40, 6);
	});

	it('80 cents off is red', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, C4 + 0.8));
		expect(r.verdict).toBe('red');
		expect(r.medianCents).toBeCloseTo(80, 6);
	});

	it('silent through a note is red with no median', () => {
		const r = scoreOne(note(0, 1000, C4), silent);
		expect(r.verdict).toBe('red');
		expect(r.medianCents).toBeNull();
		expect(r.voicedFraction).toBe(0);
	});

	it('vibrato of +-25 cents around the target is green', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, C4 + 0.25 * Math.sin((2 * Math.PI * 5.5 * t) / 1000)));
		expect(r.verdict).toBe('green');
		expect(r.coverage).toBe(1);
		expect(Math.abs(r.medianCents!)).toBeLessThan(5);
	});

	it('in tune for only part of the note is amber', () => {
		// In tune for the first ~40% of the window, then wildly off.
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, t < 450 ? C4 : C4 + 2));
		expect(r.verdict).toBe('amber');
		expect(r.coverage).toBeGreaterThanOrEqual(0.3);
		expect(r.coverage).toBeLessThan(0.6);
	});
});

describe('scoreNotes: timing', () => {
	it('a late start inside the attack grace is still green', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => (t < 100 ? silent(t) : sung(t, C4)));
		expect(r.verdict).toBe('green');
		expect(r.coverage).toBe(1);
	});

	it('a scoop from below inside the grace is forgiven', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, t < 110 ? C4 - 1.5 + t / 100 : C4));
		expect(r.verdict).toBe('green');
		expect(r.coverage).toBe(1);
	});

	it('a late start well beyond the grace loses green', () => {
		// Silent for half the note: in tune for 450 of the 830 ms window.
		const late = scoreOne(note(0, 1000, C4), (t) => (t < 500 ? silent(t) : sung(t, C4)));
		expect(late.verdict).toBe('amber');
		// Silent for 80%: under the amber coverage, and mostly unvoiced.
		const veryLate = scoreOne(note(0, 1000, C4), (t) => (t < 800 ? silent(t) : sung(t, C4)));
		expect(veryLate.verdict).toBe('red');
	});

	it('moving to the next pitch inside the release is forgiven', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, t < 960 ? C4 : D4));
		expect(r.coverage).toBe(1);
	});

	it('a latency offset moves a late stream back into place', () => {
		// The singer is right on time, but the mic reports 300 ms late.
		const notes = [note(0, 500, C4), note(500, 500, E4), note(1000, 500, G4)];
		const target = (t: number) => (t < 500 ? C4 : t < 1000 ? E4 : G4);
		const frames = stream(0, 2000, (t) => (t < 300 ? silent(t) : sung(t, target(t - 300))));

		const unshifted = scoreNotes(notes, frames).map((r) => r.verdict);
		expect(unshifted).not.toEqual(['green', 'green', 'green']);

		const shifted = scoreNotes(notes, frames, { latencyMs: 300 });
		expect(shifted.map((r) => r.verdict)).toEqual(['green', 'green', 'green']);
		expect(shifted.every((r) => r.coverage === 1)).toBe(true);
	});
});

describe('scoreNotes: what is judged', () => {
	it('a note too short to judge is unscored, never red', () => {
		// 150 ms: the window is only 150 - 120 - 50 < 80 ms.
		const r = scoreOne(note(0, 150, C4), silent);
		expect(r.verdict).toBe('unscored');
		expect(r.medianCents).toBeNull();
	});

	it('a window with too few frames is unscored', () => {
		// Long enough, but the tracker only reported twice inside the window.
		const frames = [sung(0, C4), sung(300, C4), sung(600, C4), sung(1200, C4)];
		const [r] = scoreNotes([note(0, 1000, C4)], frames);
		expect(r.verdict).toBe('unscored');
		expect(r.frameCount).toBe(2);
	});

	it('rests are skipped', () => {
		const notes = [note(0, 500, C4), note(500, 500), note(1000, 500, D4)];
		const frames = stream(0, 1700, (t) => (t < 500 ? sung(t, C4) : t < 1000 ? silent(t) : sung(t, D4)));
		const results = scoreNotes(notes, frames);
		expect(results.map((r) => r.index)).toEqual([0, 2]);
		expect(results.map((r) => r.verdict)).toEqual(['green', 'green']);
	});

	it('low-confidence noise frames are ignored', () => {
		// Every third frame is a confident-looking wrong pitch at low
		// confidence: they count as silence, not as wrong notes.
		let i = 0;
		const r = scoreOne(note(0, 1000, C4), (t) => (i++ % 3 === 0 ? sung(t, C4 + 5, 0.3) : sung(t, C4)));
		expect(r.verdict).toBe('green');
		expect(r.medianCents).toBeCloseTo(0, 6);
		expect(r.voicedFraction).toBeCloseTo(2 / 3, 1);
	});

	it('an octave-down singer is green with anyOctave, red without', () => {
		const at = (t: number) => sung(t, C4 - 12 + 0.1);
		const strict = scoreOne(note(0, 1000, C4), at);
		expect(strict.verdict).toBe('red');
		expect(strict.medianCents).toBeCloseTo(-1190, 6);

		const lenient = scoreOne(note(0, 1000, C4), at, { anyOctave: true });
		expect(lenient.verdict).toBe('green');
		expect(lenient.medianCents).toBeCloseTo(10, 6);
	});

	it('a chord in the part is judged against the member sung', () => {
		const low = scoreOne(note(0, 1000, C4, E4, G4), (t) => sung(t, E4 + 0.1));
		expect(low.verdict).toBe('green');
		expect(low.targetMidi).toBe(E4);
		expect(low.medianCents).toBeCloseTo(10, 6);

		const between = scoreOne(note(0, 1000, C4, G4), (t) => sung(t, D4));
		expect(between.verdict).toBe('red');
	});

	it('tolerance and amber thresholds come from the settings', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, C4 - 0.4), { toleranceCents: 45 });
		expect(r.verdict).toBe('green');
		const r2 = scoreOne(note(0, 1000, C4), (t) => sung(t, C4 - 0.4), { amberCents: 35 });
		expect(r2.verdict).toBe('red');
	});
});

describe('timedNotesFromSteps', () => {
	const step = (wholes: number, durationWholes: number, ...midiPitches: number[]): PracticeStep => ({
		wholes,
		durationWholes,
		noteIds: [`s${wholes}`],
		midiPitches
	});

	it('converts with a fixed ms per whole and drops rests', () => {
		// 120 bpm in quarters: a whole note is 2000 ms.
		const notes = timedNotesFromSteps([step(0, 0.25, C4), step(0.25, 0.25), step(0.5, 0.5, D4, G4)], 2000);
		expect(notes).toEqual([
			{ noteIds: ['s0'], startMs: 0, durationMs: 500, midiPitches: [C4] },
			{ noteIds: ['s0.5'], startMs: 1000, durationMs: 1000, midiPitches: [D4, G4] }
		]);
	});

	it('accepts a time map for tempo changes or offsets', () => {
		const notes = timedNotesFromSteps([step(1, 1, C4)], (w) => 500 + w * 1000 + (w > 1 ? (w - 1) * 1000 : 0));
		expect(notes[0].startMs).toBe(1500);
		expect(notes[0].durationMs).toBe(2000);
	});
});

describe('NoteScorer: incremental', () => {
	const notes = [
		note(0, 400, C4),
		note(400, 400),
		note(800, 600, D4),
		note(1400, 100, E4),
		note(1500, 800, E4, G4),
		note(2300, 700, G4)
	];
	const melody = (t: number): PitchFrame => {
		if (t < 400) return sung(t, C4 + 0.05);
		if (t < 800) return silent(t);
		if (t < 1400) return sung(t, D4 - 0.4);
		if (t < 2300) return sung(t, G4);
		return t < 2800 ? silent(t) : sung(t, G4);
	};
	const latencyMs = 150;
	const frames = stream(0, 3400, (t) => ({ ...melody(t - latencyMs), timeMs: t }));

	it('gives the same verdicts as the batch form, each note once, as notes pass', () => {
		const batch = scoreNotes(notes, frames, { latencyMs });

		const scorer = new NoteScorer(notes, { latencyMs });
		const live: NoteScore[] = [];
		for (const frame of frames) {
			scorer.push(frame);
			for (const r of scorer.finalizeUntil(frame.timeMs)) {
				// Never before the note's window has passed on the mic clock.
				expect(frame.timeMs - latencyMs).toBeGreaterThanOrEqual(r.note.startMs + r.note.durationMs - 50);
				live.push(r);
			}
		}
		live.push(...scorer.finalizeAll());

		expect(live).toEqual(batch);
		expect(scorer.done).toBe(true);
		expect(scorer.results).toEqual(batch);
		expect(batch.map((r) => [r.index, r.verdict])).toEqual([
			[0, 'green'],
			[2, 'amber'],
			[3, 'unscored'],
			[4, 'green'],
			[5, 'red']
		]);
	});

	it('finalizeUntil holds back a note until its window has passed', () => {
		const scorer = new NoteScorer([note(0, 1000, C4)]);
		for (const frame of stream(0, 900, (t) => sung(t, C4))) scorer.push(frame);
		expect(scorer.finalizeUntil(900)).toEqual([]);
		expect(scorer.finalizeUntil(950)).toHaveLength(1);
		expect(scorer.finalizeUntil(2000)).toEqual([]);
	});
});

describe('scoreNotes: vibrato', () => {
	const wobble = (centre: number, cents: number) => (t: number) => sung(t, centre + (cents / 100) * Math.sin((2 * Math.PI * 5.5 * t) / 1000));
	const settings = { toleranceCents: 35, amberCents: 60, vibratoMs: 180 };

	it('judges a wide vibrato by its centre', () => {
		expect(scoreOne(note(0, 1000, C4), wobble(C4, 70), { ...settings, vibratoMs: 0 }).verdict).toBe('amber');
		const r = scoreOne(note(0, 1000, C4), wobble(C4, 70), settings);
		expect(r.verdict).toBe('green');
		expect(Math.abs(r.medianCents!)).toBeLessThan(8);
	});

	it('still hears a vibrato around the wrong pitch', () => {
		expect(scoreOne(note(0, 1000, C4), wobble(C4 - 0.5, 50), settings).verdict).toBe('amber');
		expect(scoreOne(note(0, 1000, C4), wobble(C4 + 1, 70), settings).verdict).toBe('red');
	});

	it('does not blend a detector slip or another note into the pitch', () => {
		const r = scoreOne(note(0, 1000, C4), (t) => sung(t, Math.round(t / FRAME_MS) % 7 === 0 ? C4 - 12 : C4), settings);
		expect(r.verdict).toBe('green');
		expect(r.medianCents).toBeCloseTo(0, 6);
	});
});
