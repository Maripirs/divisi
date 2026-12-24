import type { MIDITimeSignature } from '$lib/midi/types';

/**
 * The printed measure number at a score position given in whole notes (the
 * unit the score cursor and stored annotation positions both use). Kept pure
 * and out of `annotations.svelte.ts` so it can be unit tested without the
 * Svelte runtime.
 *
 * Without a pickup, measures number from 1 at position 0. With one,
 * `pickupWholeNotes` long, everything before its end is measure 0 and the
 * full bars after it number from 1, matching the printed score (and the
 * `<measure number="0" implicit="yes">` `musicXmlConverter.ts` writes).
 */
export function measureNumberAt(
	wholeNotes: number,
	timeSignature: MIDITimeSignature,
	pickupWholeNotes = 0
): number {
	const measureLenWholeNotes = timeSignature.numerator / timeSignature.denominator;
	if (measureLenWholeNotes <= 0) return 1;
	if (pickupWholeNotes > 0) {
		if (wholeNotes < pickupWholeNotes) return 0;
		return Math.floor((wholeNotes - pickupWholeNotes) / measureLenWholeNotes) + 1;
	}
	return Math.floor(wholeNotes / measureLenWholeNotes) + 1;
}

/** `ParsedMIDI.pickupMs` in whole notes at the piece's own `tempoBPM` (a
 * whole note is four quarters, 240,000 ms per minute's worth of beats), the
 * same ms-per-whole-note mapping `musicXmlConverter.ts` hands the player.
 * `undefined` when there is no pickup. */
export function pickupWholeNotesFor(parsed: { pickupMs?: number; tempoBPM: number }): number | undefined {
	return parsed.pickupMs ? parsed.pickupMs / (240_000 / parsed.tempoBPM) : undefined;
}
