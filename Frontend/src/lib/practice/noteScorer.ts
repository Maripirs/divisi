// Sing-along scoring: after each of the singer's notes has passed, judge how
// well it was sung from the mic tracker's pitch frames, as green, amber or
// red (or 'unscored' when there is too little to judge fairly).
//
// Pure TypeScript on plain numbers: no mic, no Web Audio, no Svelte, no
// clocks (all times come from the notes and the frames), so tests drive it
// with synthetic frame streams and it can be ported as is.
//
// The rule, per note (all thresholds are `NoteScorerSettings`):
// 1. Frames are moved earlier by `latencyMs` (the mic reports late, and the
//    singer hears playback late), then matched to notes by time.
// 2. Judge window: [start + attackGraceMs, end - releaseMs]. The attack grace
//    forgives a late or scooped entry; the release forgives moving early to
//    the next note. Frames outside the window do not count for this note.
// 3. 'unscored' when the window is shorter than `minWindowMs` or holds fewer
//    than `minFrames` frames of any kind. A very short note, or a stretch the
//    tracker did not report at all, never gets an unfair red.
// 4. A frame is voiced when its frequency is a positive finite number and
//    its confidence >= `minConfidence`. Everything else counts as silence.
// 5. Target: the note's pitch. For a chord in the singer's own part, the
//    chord member with the most in-tune frames (ties: the smallest |median
//    cents|), so singing any one member is fair. With `anyOctave`, cents are
//    folded into [-600, 600) like Pitch mode, so an octave off reads as 0.
// 6. coverage = in-tune frames / all frames in the window (in tune: voiced
//    and within `toleranceCents`). voicedFraction = voiced / all frames.
//    medianCents = median signed cents of the voiced frames, or null.
// 7. green when coverage >= `greenCoverage` (0.6).
//    amber when coverage >= `amberCoverage` (0.3), or when voicedFraction
//    >= `amberMinVoiced` (0.5) and |medianCents| <= `amberCents` (50): close
//    for most of the note, or in tune for part of it.
//    red otherwise, including silence through the note.
//
// Coverage counts frames rather than milliseconds: the tracker runs once per
// animation frame, so frames are close to evenly spaced, and a count is
// simpler and cheaper than integrating gaps.
//
// `NoteScorer` is the incremental form for a live run: push frames as they
// arrive and call `finalizeUntil` with the latest frame time to collect
// verdicts for notes that have passed. `scoreNotes` is the batch form built
// on it.

import { frequencyToMidi } from '$lib/audio/pitch/notes';
import { centsFrom, DEFAULT_PITCH_SESSION_SETTINGS, type PitchFrame } from './pitchSession';
import type { PracticeStep } from './stepSequence';

/** One note to score, on the same ms clock as the frames (after S2 maps both
 * to the run's timeline). An empty `midiPitches` is a rest: never scored. */
export interface TimedNote<Id = string> {
	readonly noteIds: readonly Id[];
	readonly startMs: number;
	readonly durationMs: number;
	readonly midiPitches: readonly number[];
}

export interface NoteScorerSettings {
	/** Within this many cents (either way) is in tune. Pitch mode's setting. */
	toleranceCents: number;
	/** A median within this many cents can still earn amber. */
	amberCents: number;
	/** Accept the right note in any octave, as in Pitch mode. */
	anyOctave: boolean;
	/** Frames below this confidence count as silence. */
	minConfidence: number;
	/** How much later the frames arrive than the sound they hear. Frame times
	 * are moved earlier by this before matching. */
	latencyMs: number;
	/** Frames in this long after each note's start are ignored. */
	attackGraceMs: number;
	/** Frames in this long before each note's end are ignored. */
	releaseMs: number;
	/** In-tune fraction of the window needed for green. */
	greenCoverage: number;
	/** In-tune fraction of the window that earns amber on its own. */
	amberCoverage: number;
	/** Voiced fraction of the window needed for amber by median. */
	amberMinVoiced: number;
	/** Below this many frames in the window, the note is unscored. */
	minFrames: number;
	/** Below this window length (ms), the note is unscored. */
	minWindowMs: number;
	/** Pitch is averaged over this long (ms) before it is judged, about one
	 * vibrato cycle, since a listener hears a vibrato's centre. 0: not at all. */
	vibratoMs: number;
}

export const DEFAULT_NOTE_SCORER_SETTINGS: Readonly<NoteScorerSettings> = {
	toleranceCents: DEFAULT_PITCH_SESSION_SETTINGS.toleranceCents,
	amberCents: 50,
	anyOctave: false,
	minConfidence: DEFAULT_PITCH_SESSION_SETTINGS.minConfidence,
	latencyMs: 0,
	attackGraceMs: 120,
	releaseMs: 50,
	greenCoverage: 0.6,
	amberCoverage: 0.3,
	amberMinVoiced: 0.5,
	minFrames: 3,
	minWindowMs: 80,
	vibratoMs: 0
};

export type NoteVerdict = 'green' | 'amber' | 'red' | 'unscored';

export interface NoteScore<Id = string> {
	/** Index into the notes the scorer was built with. */
	readonly index: number;
	readonly note: TimedNote<Id>;
	readonly verdict: NoteVerdict;
	/** Median signed cents off the target over the voiced frames (negative =
	 * flat), or null when nothing usable was sung. */
	readonly medianCents: number | null;
	/** Fraction of the window's frames that were voiced and in tune. */
	readonly coverage: number;
	/** Fraction of the window's frames that were voiced at all. */
	readonly voicedFraction: number;
	/** The pitch judged against (the chord member chosen), or null when the
	 * note is unscored or nothing was sung. */
	readonly targetMidi: number | null;
	/** Frames in the judge window. */
	readonly frameCount: number;
}

/**
 * The pitched steps of a part as timed notes. `toMs` is either a fixed ms
 * per whole note (a constant tempo from the score start) or a function from
 * whole notes to ms (for tempo changes, a seek offset, or a time map S2
 * already has). A step ends at its onset plus `durationWholes`. Rest steps
 * are dropped.
 */
export function timedNotesFromSteps<S extends PracticeStep>(
	steps: readonly S[],
	toMs: number | ((wholes: number) => number)
): TimedNote<S['noteIds'][number]>[] {
	const at = typeof toMs === 'number' ? (wholes: number) => wholes * toMs : toMs;
	const notes: TimedNote<S['noteIds'][number]>[] = [];
	for (const step of steps) {
		if (step.midiPitches.length === 0) continue;
		const startMs = at(step.wholes);
		notes.push({
			noteIds: step.noteIds,
			startMs,
			durationMs: at(step.wholes + step.durationWholes) - startMs,
			midiPitches: step.midiPitches
		});
	}
	return notes;
}

/**
 * Incremental scorer for a live run. Build it with the part's notes (any
 * order is accepted; they are walked by start time), `push` every frame in
 * time order, and call `finalizeUntil(latestFrameTimeMs)` to collect the
 * notes whose judge window has fully passed. Each note is finalized once.
 *
 * Per frame the work is a frequency to MIDI conversion and a push into the
 * buffer of each note whose window holds the frame (usually one), so it is
 * cheap at 60 frames a second. Medians are computed once, at finalize.
 */
export class NoteScorer<Id = string> {
	readonly notes: readonly TimedNote<Id>[];
	#settings: NoteScorerSettings;
	/** Indices of pitched notes, by start time. */
	#order: number[];
	/** Judge window per note index, in note time. */
	#winStart: Float64Array;
	#winEnd: Float64Array;
	/** Frames seen in each note's window. */
	#frames: Int32Array;
	/** Sung MIDI (fractional) of each voiced frame in the window, lazily
	 * allocated per note and released once finalized. */
	#sung: (number[] | null)[];
	/** Position in `#order` of the first note not yet finalized. */
	#firstOpen = 0;
	/** Position in `#order` before which every window has closed for good
	 * (frames only move forward), so `push` never revisits those notes even
	 * if nobody finalizes them until the end. */
	#firstLive = 0;
	#finalized: Uint8Array;
	#results: NoteScore<Id>[] = [];

	constructor(notes: readonly TimedNote<Id>[], settings: Partial<NoteScorerSettings> = {}) {
		this.notes = notes;
		this.#settings = { ...DEFAULT_NOTE_SCORER_SETTINGS, ...settings };
		const n = notes.length;
		this.#winStart = new Float64Array(n);
		this.#winEnd = new Float64Array(n);
		this.#frames = new Int32Array(n);
		this.#finalized = new Uint8Array(n);
		this.#sung = new Array(n).fill(null);
		this.#order = [];
		for (let i = 0; i < n; i++) {
			const note = notes[i];
			this.#winStart[i] = note.startMs + this.#settings.attackGraceMs;
			this.#winEnd[i] = note.startMs + note.durationMs - this.#settings.releaseMs;
			if (note.midiPitches.length > 0) this.#order.push(i);
		}
		this.#order.sort((a, b) => notes[a].startMs - notes[b].startMs || a - b);
	}

	get settings(): Readonly<NoteScorerSettings> {
		return this.#settings;
	}

	/** Every verdict so far, in the order they were finalized. */
	get results(): readonly NoteScore<Id>[] {
		return this.#results;
	}

	/** True once every pitched note has a verdict. */
	get done(): boolean {
		return this.#firstOpen >= this.#order.length;
	}

	/** Feeds one frame (raw mic time; the latency shift happens here). Frames
	 * must not go backwards in time. */
	push(frame: PitchFrame): void {
		const s = this.#settings;
		const t = frame.timeMs - s.latencyMs;
		const f = frame.frequency;
		const voiced = f !== null && Number.isFinite(f) && f > 0 && frame.confidence >= s.minConfidence;
		const sungMidi = voiced ? frequencyToMidi(f!) : 0;
		const order = this.#order;
		while (this.#firstLive < order.length && this.#winEnd[order[this.#firstLive]] < t) this.#firstLive++;
		for (let k = Math.max(this.#firstLive, this.#firstOpen); k < order.length; k++) {
			const i = order[k];
			// Notes are by start, and a window starts a fixed grace after its
			// note, so no later note can hold this frame either.
			if (this.#winStart[i] > t) break;
			if (this.#finalized[i] || t > this.#winEnd[i]) continue;
			this.#frames[i]++;
			if (voiced) {
				const buffer = this.#sung[i] ?? (this.#sung[i] = []);
				buffer.push(sungMidi);
			}
		}
	}

	/** Finalizes every note whose judge window ends at or before `timeMs`
	 * (raw mic time, like a frame's) once the latency is taken off, and
	 * returns their verdicts, in start order. Pass the latest frame's time:
	 * a frame after the window means the window has had all its frames. */
	finalizeUntil(timeMs: number): NoteScore<Id>[] {
		const t = timeMs - this.#settings.latencyMs;
		const order = this.#order;
		const out: NoteScore<Id>[] = [];
		for (let k = this.#firstOpen; k < order.length; k++) {
			const i = order[k];
			if (this.notes[i].startMs > t) break;
			if (this.#finalized[i] || this.#winEnd[i] > t) continue;
			out.push(this.#finalize(i));
		}
		while (this.#firstOpen < order.length && this.#finalized[order[this.#firstOpen]]) this.#firstOpen++;
		return out;
	}

	/** Finalizes every remaining note (end of the run). */
	finalizeAll(): NoteScore<Id>[] {
		return this.finalizeUntil(Infinity);
	}

	#finalize(i: number): NoteScore<Id> {
		this.#finalized[i] = 1;
		const result = judgeNote(i, this.notes[i], this.#frames[i], this.#sung[i] ?? [], this.#winEnd[i] - this.#winStart[i], this.#settings);
		this.#sung[i] = null;
		this.#results.push(result);
		return result;
	}
}

/** Semitones: further than this from a reading, a neighbour is another note or a
 * detector slip, not vibrato. */
const VIBRATO_REACH = 2;

/** Averages each reading with the ones up to `reach` frames either side. */
function steady(sung: readonly number[], reach: number): readonly number[] {
	if (reach < 1) return sung;
	return sung.map((midi, i) => {
		let sum = 0;
		let count = 0;
		// Shorter near the ends, so both sides always weigh the same.
		const side = Math.min(reach, i, sung.length - 1 - i);
		for (let j = i - side; j <= i + side; j++) {
			if (Math.abs(sung[j] - midi) > VIBRATO_REACH) continue;
			sum += sung[j];
			count++;
		}
		return sum / count;
	});
}

/** Scores every pitched note against a finished stream of frames (in time
 * order). Results are in start order; rests have none. */
export function scoreNotes<Id>(
	notes: readonly TimedNote<Id>[],
	frames: readonly PitchFrame[],
	settings: Partial<NoteScorerSettings> = {}
): NoteScore<Id>[] {
	const scorer = new NoteScorer(notes, settings);
	for (const frame of frames) scorer.push(frame);
	return scorer.finalizeAll();
}

function median(values: number[]): number {
	const sorted = values.slice().sort((a, b) => a - b);
	const mid = sorted.length >> 1;
	return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function judgeNote<Id>(
	index: number,
	note: TimedNote<Id>,
	frameCount: number,
	raw: readonly number[],
	windowMs: number,
	s: NoteScorerSettings
): NoteScore<Id> {
	if (windowMs < s.minWindowMs || frameCount < s.minFrames) {
		return { index, note, verdict: 'unscored', medianCents: null, coverage: 0, voicedFraction: 0, targetMidi: null, frameCount };
	}
	const sung = steady(raw, Math.round((s.vibratoMs / 2) * (frameCount / windowMs)));
	const voicedFraction = sung.length / frameCount;
	if (sung.length === 0) {
		return { index, note, verdict: 'red', medianCents: null, coverage: 0, voicedFraction: 0, targetMidi: null, frameCount };
	}

	let best: { target: number; inTune: number; median: number } | null = null;
	const cents: number[] = new Array(sung.length);
	for (const target of note.midiPitches) {
		let inTune = 0;
		for (let j = 0; j < sung.length; j++) {
			cents[j] = centsFrom(sung[j], target, s.anyOctave);
			if (Math.abs(cents[j]) <= s.toleranceCents) inTune++;
		}
		const med = median(cents);
		if (best === null || inTune > best.inTune || (inTune === best.inTune && Math.abs(med) < Math.abs(best.median))) {
			best = { target, inTune, median: med };
		}
	}

	const { target, inTune, median: medianCents } = best!;
	const coverage = inTune / frameCount;
	let verdict: NoteVerdict = 'red';
	if (coverage >= s.greenCoverage) verdict = 'green';
	else if (coverage >= s.amberCoverage || (voicedFraction >= s.amberMinVoiced && Math.abs(medianCents) <= s.amberCents)) {
		verdict = 'amber';
	}
	return { index, note, verdict, medianCents, coverage, voicedFraction, targetMidi: target, frameCount };
}
