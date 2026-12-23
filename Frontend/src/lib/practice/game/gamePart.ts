// One singer's line, ready for the game: the part on its own staff as an
// engine score, its notes in order, and which mixer parts it stands for.

import { convertVisualParts } from '$lib/midi/musicXmlConverter';
import type { MixPart, ParsedMIDI, VisualState } from '$lib/midi/types';
import { midiPitchForEngineNote } from '$lib/components/score/engineAdapter';
import type { NoteId, OnsetIndex, Score } from 'notation-engine';
import { buildStepSequence, type PracticeStep } from '../stepSequence';
import { staffPosition, type TrailTarget } from './pitchTrail';

type Engine = typeof import('notation-engine');

/** A choice in the part picker: one staff, which may hold both desks of an
 * automatically split part. */
export interface PartChoice {
	readonly key: string;
	readonly label: string;
	readonly mixParts: readonly MixPart[];
}

/** A struck note (or chord) with any notes tied to it. */
export interface GameNote extends TrailTarget {
	readonly id: NoteId;
}

export interface GamePart {
	readonly score: Score;
	readonly onsets: OnsetIndex;
	readonly msPerWholeNote: number;
	/** What the controller scores. */
	readonly steps: readonly PracticeStep[];
	/** Each step's struck heads, parallel to `steps`. */
	readonly heads: readonly (readonly GameNote[])[];
	/** Key signature (fifths) at each step, parallel to `steps`. */
	readonly fifths: readonly number[];
}

/** The parts someone can sing: every voice staff with notes in it. */
export function partChoices(parsed: ParsedMIDI): PartChoice[] {
	const sung = new Set(parsed.notes.map((note) => note.partId));
	const voices = parsed.parts.filter((part) => part.base !== 'accompaniment' && sung.has(part.id));
	const choices: PartChoice[] = [];
	const merged = new Set<string>();
	for (const part of voices) {
		// Automatic splits are printed as one staff, so they are one choice.
		if (part.autoSplit) {
			if (merged.has(part.base)) continue;
			merged.add(part.base);
			const desks = voices.filter((other) => other.autoSplit && other.base === part.base);
			choices.push({ key: part.base, label: part.base[0].toUpperCase() + part.base.slice(1), mixParts: desks.map((d) => d.id) });
		} else choices.push({ key: part.id, label: part.label, mixParts: [part.id] });
	}
	return choices;
}

export function buildGamePart(engine: Engine, parsed: ParsedMIDI, choice: PartChoice): GamePart {
	const visual = Object.fromEntries(
		parsed.parts.map((part) => [part.id, choice.mixParts.includes(part.id) ? 'active' : 'off'])
	) as Record<MixPart, VisualState>;
	const { xml, msPerWholeNote } = convertVisualParts(parsed, visual);
	const score = engine.importMusicXml(xml);
	// One staff, already named by the picker: no name in front of the clef.
	score.parts.length = 0;
	const onsets = engine.createOnsetIndex(score);
	const steps = buildStepSequence(score, onsets, { joinTies: true });
	const place = new Map<NoteId, { note: GameNote; fifths: number }>();
	for (const staff of score.staves) {
		for (const measure of staff.measures) {
			const fifths = score.keyFifthsAt(measure.index, staff.index);
			for (const note of measure.notes) {
				const midi = midiPitchForEngineNote(note);
				if (midi === null || !note.pitch) continue;
				place.set(note.id, { note: { id: note.id, midi, position: staffPosition(note.pitch) }, fifths });
			}
		}
	}
	const tiedInto = new Set<NoteId>();
	for (const staff of score.staves) for (const m of staff.measures) for (const n of m.notes) if (n.tiedToId) tiedInto.add(n.tiedToId);
	return {
		score,
		onsets,
		msPerWholeNote,
		steps,
		heads: steps.map((step) => step.noteIds.filter((id) => !tiedInto.has(id)).flatMap((id) => place.get(id)?.note ?? [])),
		fifths: steps.map((step) => place.get(step.noteIds[0])?.fifths ?? 0)
	};
}
