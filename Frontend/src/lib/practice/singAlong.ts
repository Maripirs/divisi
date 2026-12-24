// Sing-along: the run under the sing game (the piece page's Sing mode).
// Playback runs from the current position in the singer's own mix (their
// part included, so they can sing along with it; the page's tracker uses
// echo cancellation so a speaker's guide part is not scored as sung), the mic
// listens the whole time,
// and each of the singer's notes gets a verdict (S1's `NoteScorer`) once it
// has passed. This file is the run controller: start, the one clock, how a
// run ends. `SingGame` wires it to the real `MidiPlayer` and mic tracker and
// draws the verdicts on its moving line.
//
// Pure TypeScript over injected interfaces: no Web Audio, no getUserMedia, no
// Svelte, so tests drive it with a fake player, fake frames and a fake clock.
//
// The one clock (the run timeline), in real ms from the run's start:
// - Notes: a step at `wholes` sits at `(wholes * msPerWholeNote - startMs) /
//   rate`, where `startMs` is the player position the run started from and
//   `rate` is the playback tempo over the piece's own (fixed for the run: a
//   tempo change ends it).
// - Frames: each mic frame is stamped by reading the player's own position
//   when the frame arrives, mapped the same way. The player's position comes
//   straight off its `AudioContext` clock, so frames and notes share one
//   source of truth and no wall-clock guess is involved. The frame's own
//   `timeMs` (the tracker's frame clock) is only used to spot a seek: the
//   position moving much more or less than the time that passed.
// - Latency: what the singer hears lags the player position (output), and
//   the mic reports late (input plus the detector's window). The scorer
//   subtracts `latencyMs` from frame times itself, so this controller never
//   shifts frames; it only hands the estimate to the scorer.
//
// A run ends on Stop, pause, seek, tempo change, part change (the page calls
// `end`), leaving the mode, or once every note has a verdict / playback
// reaches the end. Ending releases the mic, keeps
// every verdict so far, and leaves notes not yet passed without one. A new
// `start` clears the previous run's verdicts. The scorer cannot be reset, so
// every run builds a new one.

import { frequencyToMidi } from '$lib/audio/pitch/notes';
import { NoteScorer, type NoteScore, type NoteScorerSettings, type NoteVerdict, type TimedNote } from './noteScorer';
import { MicListener, type MicStatus, type PitchTrackerFactory } from './pitchMode';
import { centsFrom, type PitchFrame } from './pitchSession';

/** What a run needs from the player. `MidiPlayer` fits as is. */
export interface SingAlongPlayer {
	/** Musical position in ms at the piece's own tempo, read live off the
	 * audio clock while playing. */
	readonly positionMs: number;
	readonly isPlaying: boolean;
	readonly tempoBPM: number;
	readonly baseBPM: number;
	/** The piece's length in the same unit as `positionMs`. */
	readonly duration: number;
	/** The audio output's own latency (ms) where the platform reports it. */
	readonly outputLatencyMs?: number | null;
	/** Unlocks audio output synchronously inside the Start tap, so `play()`
	 * after the mic prompt still sounds on iOS Safari. */
	unlock?(): void;
	play(): Promise<void>;
	pause(): void;
}

/** The least of a practice step a run scores: its onset, length and pitches
 * (Slice 3's `PracticeStep` fits). */
export interface SingAlongStep<Id> {
	readonly wholes: number;
	readonly durationWholes: number;
	readonly noteIds: readonly Id[];
	readonly midiPitches: readonly number[];
}

export interface LatencySources {
	/** The player's reported output latency, ms, or null. */
	outputMs: number | null;
	/** The mic tracker's reported input latency, ms, or null. */
	inputMs: number | null;
}

/** Output latency assumed when the platform reports none. */
export const DEFAULT_OUTPUT_LATENCY_MS = 60;
/** Input latency assumed when the tracker reports none (about half a 2048
 * sample detection window plus a little for the mic itself). */
export const DEFAULT_INPUT_LATENCY_MS = 40;

/**
 * How late, in ms, a mic frame reports the singer's response to the music
 * at a given player position: the output latency (the singer hears the
 * music late) plus the input latency (the mic and detector report late).
 * Missing parts fall back to constants. The single place S6's per-device
 * calibration replaces.
 */
export function estimateLatencyMs({ outputMs, inputMs }: LatencySources): number {
	const out = outputMs !== null && Number.isFinite(outputMs) && outputMs >= 0 ? outputMs : DEFAULT_OUTPUT_LATENCY_MS;
	const input = inputMs !== null && Number.isFinite(inputMs) && inputMs >= 0 ? inputMs : DEFAULT_INPUT_LATENCY_MS;
	return out + input;
}

/** How far (ms, on the run timeline) the position may drift from the time
 * that passed between two frames before it counts as a seek. Frames arrive
 * every ~16 ms; a seek moves by a measure or more. */
export const SEEK_TOLERANCE_MS = 250;

/** 'idle': no run yet. 'starting': asking for the mic and starting
 * playback. 'running': scoring. 'ended': a run finished or was cut short;
 * its verdicts stay. */
export type SingAlongStatus = 'idle' | 'starting' | 'running' | 'ended';

/** Why the last run ended. 'finished': every note has a verdict, or the
 * piece ended. 'stopped': the singer pressed Stop. 'paused' / 'seeked' /
 * 'tempo': playback changed under the run. 'interrupted': the page ended it
 * (part change, leaving the mode). */
export type SingAlongEndReason = 'finished' | 'stopped' | 'paused' | 'seeked' | 'tempo' | 'interrupted';

export interface VerdictTally {
	readonly green: number;
	readonly amber: number;
	readonly red: number;
	readonly unscored: number;
}

export interface SingAlongState<Id = string> {
	readonly mic: MicStatus;
	readonly status: SingAlongStatus;
	readonly endReason: SingAlongEndReason | null;
	/** Every note id of every judged note (a chord's members share theirs),
	 * this run only. A new map whenever a verdict arrives. */
	readonly verdicts: ReadonlyMap<Id, NoteVerdict>;
	/** The judged notes, in the order they were judged. */
	readonly scores: readonly NoteScore<Id>[];
	readonly tally: VerdictTally;
	/** Pitched notes from the run's start to the end of the part. */
	readonly total: number;
	/** Signed cents from the sung pitch to the note being sung, for the
	 * needle, or null with no usable pitch (or no run). */
	readonly centsOff: number | null;
	/** The latency the run's scorer uses, or null before one starts. */
	readonly latencyMs: number | null;
}

/** One mic frame placed in the music, for drawing what was sung. */
export interface SingAlongReading {
	/** Where in the piece the sound was sung, in whole notes from the score
	 * start, already corrected for the run's latency. */
	readonly wholes: number;
	/** The sung pitch as a fractional MIDI number, or null for silence or a
	 * reading below the scorer's `minConfidence`. */
	readonly midi: number | null;
}

export interface SingAlongOptions<Id> {
	player: SingAlongPlayer;
	createTracker: PitchTrackerFactory;
	/** Every frame the scorer gets, in time order. */
	onReading?: (reading: SingAlongReading) => void;
	onChange?: (state: SingAlongState<Id>) => void;
	/** Defaults to `estimateLatencyMs`. */
	estimateLatency?: (sources: LatencySources) => number;
}

const EMPTY_TALLY: VerdictTally = { green: 0, amber: 0, red: 0, unscored: 0 };

interface RunClock {
	/** Player position (musical ms) the run started from. */
	startMs: number;
	/** Playback tempo over the piece's own. */
	rate: number;
	tempoBPM: number;
}

export class SingAlongController<Id = string> {
	readonly #player: SingAlongPlayer;
	readonly #mic: MicListener;
	readonly #onChange: (state: SingAlongState<Id>) => void;
	readonly #onReading: ((reading: SingAlongReading) => void) | undefined;
	readonly #estimateLatency: (sources: LatencySources) => number;

	#steps: readonly SingAlongStep<Id>[] = [];
	#msPerWholeNote = 0;
	#settings: Partial<NoteScorerSettings> = {};

	#status: SingAlongStatus = 'idle';
	#endReason: SingAlongEndReason | null = null;
	#verdicts: ReadonlyMap<Id, NoteVerdict> = new Map();
	#scores: readonly NoteScore<Id>[] = [];
	#tally: VerdictTally = EMPTY_TALLY;
	#total = 0;
	#centsOff: number | null = null;
	#latencyMs: number | null = null;

	/** Bumped on every start and end, so frames and a late resolve from an
	 * earlier run are dropped. */
	#generation = 0;
	#clock: RunClock | null = null;
	#scorer: NoteScorer<Id> | null = null;
	#notes: readonly TimedNote<Id>[] = [];
	/** The last frame used: its run time and its tracker time. */
	#last: { runMs: number; frameMs: number } | null = null;
	/** Index into `#notes` of the note the needle compares against. */
	#needleIndex = 0;
	#state: SingAlongState<Id>;

	constructor(options: SingAlongOptions<Id>) {
		this.#player = options.player;
		this.#onChange = options.onChange ?? (() => {});
		this.#onReading = options.onReading;
		this.#estimateLatency = options.estimateLatency ?? estimateLatencyMs;
		this.#mic = new MicListener(options.createTracker, () => this.#emit());
		this.#state = this.#snapshot();
	}

	get state(): SingAlongState<Id> {
		return this.#state;
	}

	get running(): boolean {
		return this.#status === 'starting' || this.#status === 'running';
	}

	/** The part to score and the score's tempo map (constant: ms per whole
	 * note at the piece's own tempo). A run in progress ends first: its notes
	 * no longer match. The same steps again change nothing. */
	setSteps(steps: readonly SingAlongStep<Id>[], msPerWholeNote: number): void {
		if (steps === this.#steps && msPerWholeNote === this.#msPerWholeNote) return;
		if (this.running) this.end('interrupted');
		this.#steps = steps;
		this.#msPerWholeNote = msPerWholeNote;
	}

	/** Scorer settings for the next run (tolerance, any octave, ...). The
	 * latency is always the controller's estimate. */
	setSettings(settings: Partial<NoteScorerSettings>): void {
		this.#settings = { ...this.#settings, ...settings };
	}

	/**
	 * Starts a run from the player's current position: unlocks audio
	 * (synchronously, inside the tap), asks for the mic,
	 * then starts playback and scoring. Clears the last run's verdicts. When
	 * the mic is refused or missing the run never starts (`mic` shows why)
	 * and playback stays where it was.
	 */
	async start(): Promise<void> {
		if (this.running) return;
		const generation = ++this.#generation;
		this.#verdicts = new Map();
		this.#scores = [];
		this.#tally = EMPTY_TALLY;
		this.#total = 0;
		this.#centsOff = null;
		this.#latencyMs = null;
		this.#endReason = null;
		this.#scorer = null;
		this.#clock = null;
		this.#last = null;
		this.#status = 'starting';
		this.#player.unlock?.();
		this.#emit();

		const listening = await this.#mic.start((frame) => this.#onFrame(generation, frame));
		if (generation !== this.#generation) return;
		if (!listening) {
			this.#player.pause();
			this.#status = 'idle';
			this.#emit();
			return;
		}

		const player = this.#player;
		const startMs = player.positionMs;
		const rate = player.baseBPM > 0 ? player.tempoBPM / player.baseBPM : 1;
		const mpw = this.#msPerWholeNote;
		// Notes from the start position on; one already sounding is skipped
		// (the singer could not have come in on it).
		const steps = this.#steps.filter((step) => step.wholes * mpw >= startMs - 1);
		const toRunMs = (wholes: number) => (wholes * mpw - startMs) / rate;
		this.#notes = steps
			.filter((step) => step.midiPitches.length > 0)
			.map((step) => ({
				noteIds: step.noteIds,
				startMs: toRunMs(step.wholes),
				durationMs: toRunMs(step.wholes + step.durationWholes) - toRunMs(step.wholes),
				midiPitches: step.midiPitches
			}));
		this.#total = this.#notes.length;
		this.#needleIndex = 0;

		try {
			await player.play();
		} catch {
			// A player that cannot start leaves nothing to score.
		}
		if (generation !== this.#generation) return;
		if (!player.isPlaying) {
			this.#end('paused');
			return;
		}
		this.#latencyMs = this.#estimateLatency({ outputMs: player.outputLatencyMs ?? null, inputMs: this.#mic.inputLatencyMs });
		this.#scorer = new NoteScorer(this.#notes, { ...this.#settings, latencyMs: this.#latencyMs });
		this.#clock = { startMs, rate, tempoBPM: player.tempoBPM };
		this.#status = 'running';
		if (this.#scorer.done) {
			this.#end('finished');
			return;
		}
		this.#emit();
	}

	/** Forgets the last run's verdicts (back to 'idle'), e.g. when the score
	 * they were for is replaced. Ends a run in progress first. */
	clearVerdicts(): void {
		if (this.running) this.end('interrupted');
		this.#verdicts = new Map();
		this.#scores = [];
		this.#tally = EMPTY_TALLY;
		this.#total = 0;
		this.#endReason = null;
		this.#latencyMs = null;
		this.#status = 'idle';
		this.#emit();
	}

	/** The singer's Stop: ends the run and pauses playback. */
	stop(): void {
		if (!this.running) return;
		this.#player.pause();
		this.#end('stopped');
	}

	/** Ends the run without touching playback, for the page's own reasons
	 * (a seek, a part change, leaving the mode). Verdicts stay. */
	end(reason: SingAlongEndReason = 'interrupted'): void {
		this.#end(reason);
	}

	#onFrame(generation: number, frame: PitchFrame): void {
		if (generation !== this.#generation || this.#status !== 'running') return;
		const scorer = this.#scorer!;
		const clock = this.#clock!;
		const player = this.#player;
		if (!player.isPlaying) return this.#end('paused');
		if (player.tempoBPM !== clock.tempoBPM) return this.#end('tempo');
		const position = player.positionMs;
		let runMs = (position - clock.startMs) / clock.rate;
		const last = this.#last;
		if (last) {
			const moved = runMs - last.runMs;
			const passed = frame.timeMs - last.frameMs;
			if (moved < -SEEK_TOLERANCE_MS || moved - passed > SEEK_TOLERANCE_MS) return this.#end('seeked');
			// The audio clock ticks in render quanta: never step back a hair.
			runMs = Math.max(runMs, last.runMs);
		} else if (runMs < -SEEK_TOLERANCE_MS) {
			return this.#end('seeked');
		}
		this.#last = { runMs, frameMs: frame.timeMs };

		scorer.push({ timeMs: runMs, frequency: frame.frequency, confidence: frame.confidence });
		this.#read(runMs, frame);
		this.#collect(scorer.finalizeUntil(runMs));
		this.#centsOff = this.#needleCents(runMs, frame);
		if (scorer.done) return this.#end('finished');
		if (position >= player.duration) {
			this.#collect(scorer.finalizeAll());
			return this.#end('finished');
		}
		this.#emit();
	}

	#read(runMs: number, frame: PitchFrame): void {
		if (!this.#onReading || this.#msPerWholeNote <= 0) return;
		const s = this.#scorer!.settings;
		const { startMs, rate } = this.#clock!;
		const f = frame.frequency;
		const voiced = f !== null && Number.isFinite(f) && f > 0 && frame.confidence >= s.minConfidence;
		this.#onReading({
			wholes: ((runMs - s.latencyMs) * rate + startMs) / this.#msPerWholeNote,
			midi: voiced ? frequencyToMidi(f) : null
		});
	}

	/** Cents from this frame's pitch to the note sounding at its (latency
	 * corrected) time: the chord member nearest the sung pitch. */
	#needleCents(runMs: number, frame: PitchFrame): number | null {
		const s = this.#scorer!.settings;
		const f = frame.frequency;
		if (f === null || !Number.isFinite(f) || f <= 0 || frame.confidence < s.minConfidence) return null;
		const t = runMs - s.latencyMs;
		const notes = this.#notes;
		while (this.#needleIndex < notes.length - 1 && notes[this.#needleIndex + 1].startMs <= t) this.#needleIndex++;
		const note = notes[this.#needleIndex];
		if (!note || t < note.startMs) return null;
		const sung = frequencyToMidi(f);
		let best: number | null = null;
		for (const target of note.midiPitches) {
			const cents = centsFrom(sung, target, s.anyOctave);
			if (best === null || Math.abs(cents) < Math.abs(best)) best = cents;
		}
		return best;
	}

	#collect(scores: readonly NoteScore<Id>[]): void {
		if (scores.length === 0) return;
		const verdicts = new Map(this.#verdicts);
		const tally = { ...this.#tally };
		this.#scores = [...this.#scores, ...scores];
		for (const score of scores) {
			tally[score.verdict]++;
			for (const id of score.note.noteIds) verdicts.set(id, score.verdict);
		}
		this.#verdicts = verdicts;
		this.#tally = tally;
	}

	#end(reason: SingAlongEndReason): void {
		if (!this.running) return;
		this.#generation++;
		this.#status = 'ended';
		this.#endReason = reason;
		this.#centsOff = null;
		this.#scorer = null;
		this.#clock = null;
		this.#last = null;
		this.#mic.stop();
		this.#emit();
	}

	#snapshot(): SingAlongState<Id> {
		return {
			mic: this.#mic.status,
			status: this.#status,
			endReason: this.#endReason,
			verdicts: this.#verdicts,
			scores: this.#scores,
			tally: this.#tally,
			total: this.#total,
			centsOff: this.#centsOff,
			latencyMs: this.#latencyMs
		};
	}

	#emit(): void {
		const prev = this.#state;
		if (
			prev &&
			prev.mic === this.#mic.status &&
			prev.status === this.#status &&
			prev.endReason === this.#endReason &&
			prev.verdicts === this.#verdicts &&
			prev.total === this.#total &&
			prev.centsOff === this.#centsOff &&
			prev.latencyMs === this.#latencyMs
		) {
			return;
		}
		this.#state = this.#snapshot();
		this.#onChange(this.#state);
	}
}
