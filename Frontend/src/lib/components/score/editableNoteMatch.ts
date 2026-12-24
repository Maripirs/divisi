// Pairs the notes notation-engine drew with the `<note>`s of the review
// page's `EditableScore`, so a tap on the engraved score selects the right
// MusicXML note to edit, and the selected MusicXML note can be painted on
// the engraving again after every re-render.
//
// Onset + pitch alone is ambiguous on a choral score (two parts in unison
// is the norm, and a piano doubles them), so the match goes by position
// first: the engine numbers staves globally in document order, which is
// `EditableScore.staffSlots()`'s order, and both sides count measures
// from 0 within a staff. Inside one staff's measure, notes pair up by
// their onset from the measure start, their MIDI pitch (or both being a
// rest) and, where it agrees, their voice; any duplicates left (a unison
// written twice in one voice) pair in document order.
//
// Type-only engine imports, same reason as `engineAdapter.ts`: this must
// not pull the engine runtime into the page's chunk.

import type { NoteId, Pitch } from 'notation-engine';
import type { EditableNote, NotePitch } from '$lib/musicxml/editableScore';
import { midiPitchForEngineNote } from './engineAdapter';

// Whole notes; see `engineAdapter.ts`.
const EPSILON = 1e-6;

/** The slice of an engine `Score` the match walks. Structural so a test
 * could build one by hand, though the real engine is cheap to import. */
export interface MatchEngineScore {
	readonly staves: readonly {
		readonly measures: readonly {
			readonly index: number;
			readonly notes: readonly {
				readonly id: NoteId;
				readonly pitch: Pitch | null;
				readonly voice: number;
				readonly isGrace: boolean;
			}[];
		}[];
	}[];
}

/** The slice of `EditableScore` the match walks. */
export interface MatchEditableScore {
	list(): readonly EditableNote[];
	staffSlots(): readonly { partId: string; staff: number }[];
}

export interface NoteMatch {
	readonly engineToEditable: ReadonlyMap<NoteId, number>;
	readonly editableToEngine: ReadonlyMap<number, NoteId>;
}

const STEP_SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function midiForPitch(pitch: NotePitch | null): number | null {
	if (!pitch || !(pitch.step in STEP_SEMITONES)) return null;
	return 12 * (pitch.octave + 1) + STEP_SEMITONES[pitch.step] + pitch.alter;
}

interface Candidate {
	key: number; // editable index, or position in `engineIds`
	offset: number;
	midi: number | null;
	voice: number;
}

/**
 * Pairs every drawn note with its `EditableNote` index. `onsetOf` is the
 * engine's `OnsetIndex.onsetWholes`. Grace notes are left out on both
 * sides: the score view never reports a tap on one (they have no onset of
 * their own there) and the toolbar has nothing for them.
 */
export function matchEditableNotes(
	engine: MatchEngineScore,
	onsetOf: (id: NoteId) => number | undefined,
	editable: MatchEditableScore
): NoteMatch {
	const slotOf = new Map<string, number>();
	editable.staffSlots().forEach((slot, i) => slotOf.set(`${slot.partId}|${slot.staff}`, i));

	const editableGroups = new Map<string, Candidate[]>();
	for (const note of editable.list()) {
		if (note.isGrace) continue;
		const slot = slotOf.get(`${note.partId}|${note.staff}`);
		if (slot === undefined) continue;
		push(editableGroups, `${slot}|${note.measureIndex}`, {
			key: note.index,
			offset: note.offsetWholeNotes,
			midi: note.isRest ? null : midiForPitch(note.pitch),
			voice: Number(note.voice)
		});
	}

	// The engine lays every staff's bar `i` end to end at one shared start,
	// so a bar's start is its earliest onset on any staff.
	const measureStart = new Map<number, number>();
	for (const staff of engine.staves) {
		for (const measure of staff.measures) {
			for (const note of measure.notes) {
				if (note.isGrace) continue;
				const onset = onsetOf(note.id);
				if (onset === undefined) continue;
				const start = measureStart.get(measure.index);
				if (start === undefined || onset < start) measureStart.set(measure.index, onset);
			}
		}
	}
	const engineIds: NoteId[] = [];
	const engineGroups = new Map<string, Candidate[]>();
	engine.staves.forEach((staff, staffIndex) => {
		for (const measure of staff.measures) {
			const start = measureStart.get(measure.index) ?? 0;
			for (const note of measure.notes) {
				if (note.isGrace) continue;
				const onset = onsetOf(note.id);
				if (onset === undefined) continue;
				engineIds.push(note.id);
				push(engineGroups, `${staffIndex}|${measure.index}`, {
					key: engineIds.length - 1,
					offset: onset - start,
					midi: midiPitchForEngineNote(note),
					voice: note.voice
				});
			}
		}
	});

	const engineToEditable = new Map<NoteId, number>();
	const editableToEngine = new Map<number, NoteId>();
	for (const [group, ours] of editableGroups) {
		const theirs = engineGroups.get(group);
		if (!theirs) continue;
		const taken = new Set<number>();
		const pair = (strictVoice: boolean) => {
			for (const mine of ours) {
				if (editableToEngine.has(mine.key)) continue;
				const match = theirs.find(
					(other) =>
						!taken.has(other.key) &&
						Math.abs(other.offset - mine.offset) < EPSILON &&
						other.midi === mine.midi &&
						(!strictVoice || other.voice === mine.voice)
				);
				if (!match) continue;
				taken.add(match.key);
				const id = engineIds[match.key];
				engineToEditable.set(id, mine.key);
				editableToEngine.set(mine.key, id);
			}
		};
		// Voice first, so two voices' unisons on one staff each keep their
		// own head; then without it, for a source whose voice numbers the
		// engine renumbered.
		pair(true);
		pair(false);
	}
	return { engineToEditable, editableToEngine };
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}

/**
 * The note the arrow keys step to from `index`: the next (or previous)
 * note or rest in the same part, staff and voice, skipping chord members
 * and grace notes so a step lands on each event's anchor head. `null` at
 * either end.
 */
export function stepEditableNote(
	notes: readonly EditableNote[],
	index: number,
	direction: 1 | -1
): number | null {
	const from = notes[index];
	if (!from) return null;
	for (let i = index + direction; i >= 0 && i < notes.length; i += direction) {
		const note = notes[i];
		if (note.partId !== from.partId || note.staff !== from.staff || note.voice !== from.voice) continue;
		if (note.isChord || note.isGrace) continue;
		return i;
	}
	return null;
}
