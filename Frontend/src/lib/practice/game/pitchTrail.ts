// Where on the staff a sung pitch belongs, for the sing game's trail.
//
// Pure math on plain numbers. Heights are staff positions: one per line or
// space, seven to the octave, counted from C0. The piece's key decides where
// a pitch sits (in G major an F sharp is on F's line), so singing the wrong
// note lands the trail on the note that was actually sung. Close to the
// target the trail is eased onto the target's own head, so an in-tune
// accidental (a C sharp in C major) runs through its notehead rather than
// between two of them.

import { centsFrom } from '../pitchSession';

const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
const NATURALS = [0, 2, 4, 5, 7, 9, 11];
/** Step indices in the order a key signature sharpens them (F C G D A E B);
 * flats come in the reverse order. */
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6];

export function staffPosition(pitch: { readonly step: (typeof STEPS)[number]; readonly octave: number }): number {
	return pitch.octave * 7 + STEPS.indexOf(pitch.step);
}

/** MIDI number of the key's own note at a staff position. */
function scaleMidi(position: number, fifths: number): number {
	const octave = Math.floor(position / 7);
	const step = position - octave * 7;
	const order = SHARP_ORDER.indexOf(step);
	const alter = fifths > 0 ? (order < fifths ? 1 : 0) : 6 - order < -fifths ? -1 : 0;
	return 12 * (octave + 1) + NATURALS[step] + alter;
}

/** The staff position of any (fractional) MIDI pitch in a key. */
export function positionInKey(midi: number, fifths: number): number {
	let position = Math.floor(((midi - 12) * 7) / 12) - 2;
	while (scaleMidi(position + 1, fifths) <= midi) position++;
	const low = scaleMidi(position, fifths);
	return position + (midi - low) / (scaleMidi(position + 1, fifths) - low);
}

export interface TrailTarget {
	readonly midi: number;
	readonly position: number;
}

export interface TrailPlace {
	/** Staff position to draw at. */
	readonly position: number;
	/** Which target it was measured against. */
	readonly target: number;
	/** Signed cents off that target. */
	readonly cents: number;
}

/** Semitones from the target within which its own head pulls on the trail
 * (more for a head far from its place in the key, so the trail still rises
 * whenever the voice does). */
const EASE_SEMITONES = 2;

/** Places a sung pitch against the note being sung (every head of a chord is
 * a target; the nearest counts). With `anyOctave` the pitch is moved to the
 * octave nearest the target, as the scorer does. */
export function placePitch(
	sungMidi: number,
	targets: readonly TrailTarget[],
	fifths: number,
	anyOctave: boolean
): TrailPlace | null {
	let best = -1;
	let cents = Infinity;
	targets.forEach((target, i) => {
		const off = centsFrom(sungMidi, target.midi, anyOctave);
		if (Math.abs(off) < Math.abs(cents)) {
			best = i;
			cents = off;
		}
	});
	if (best < 0) return null;
	const target = targets[best];
	const off = cents / 100;
	const shift = target.position - positionInKey(target.midi, fifths);
	const pull = Math.max(0, 1 - Math.abs(off) / Math.max(EASE_SEMITONES, 3 * Math.abs(shift)));
	const position = positionInKey(target.midi + off, fifths) + shift * pull;
	return { position, target: best, cents };
}
