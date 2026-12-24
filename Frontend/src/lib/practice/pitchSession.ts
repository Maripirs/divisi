// The shapes and settings shared by singing practice: what a pitch detector
// reports (`PitchFrame`), the least a step needs to be sung (`PitchStep`),
// the default tolerances, and how far a sung pitch is from its note.
//
// Pure TypeScript on plain numbers: no mic, no Web Audio, no Svelte.

/** The least a step needs for pitch matching. An empty `midiPitches` is a
 * rest. Slice 3's richer step (onset, note ids) satisfies this as is. */
export interface PitchStep {
	readonly midiPitches: readonly number[];
}

/** One detector reading. `timeMs` must not go backwards within a run. */
export interface PitchFrame {
	timeMs: number;
	/** Hz, or null when the detector found no pitch (silence, noise). */
	frequency: number | null;
	/** Detector confidence in [0, 1]. */
	confidence: number;
	/** Loudness (RMS, full scale 1), from trackers that measure it. */
	level?: number;
}

export interface PitchSessionSettings {
	/** How far off (either way) still counts as in tune. */
	toleranceCents: number;
	/** Accept the right note in any octave (pitch class plus cents). For
	 * singers whose range sits an octave from the written part, e.g. a tenor
	 * reading a treble-clef line. */
	anyOctave: boolean;
	/** Frames below this confidence are treated like no pitch at all. */
	minConfidence: number;
}

export const DEFAULT_PITCH_SESSION_SETTINGS: Readonly<PitchSessionSettings> = {
	toleranceCents: 30,
	anyOctave: false,
	minConfidence: 0.8
};

/** Cents from `sungMidi` to `targetMidi`; folded into [-600, 600) when any
 * octave is accepted, so a note sung an octave down reads as 0. */
export function centsFrom(sungMidi: number, targetMidi: number, anyOctave: boolean): number {
	const cents = (sungMidi - targetMidi) * 100;
	if (!anyOctave) return cents;
	const folded = (((cents + 600) % 1200) + 1200) % 1200;
	return folded - 600;
}
