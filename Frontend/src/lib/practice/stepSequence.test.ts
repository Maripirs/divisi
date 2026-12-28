import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
// The real engine, statically: fine in a test (the app only ever loads it
// lazily, see `engineAdapter.ts`'s file comment).
import { createOnsetIndex, importMusicXml, type Note, type Score } from 'notation-engine';
import { groupIndexAt, midiPitchForEngineNote } from '$lib/components/score/engineAdapter';
import type { PitchStep } from './pitchSession';
import { buildStepSequence, otherStavesSounding, pitchesSoundingAt, practiceParts, type PracticeStep } from './stepSequence';

function fixture(relative: string): Score {
	return importMusicXml(readFileSync(new URL(relative, import.meta.url), 'utf8'));
}

// Public-domain demo piece: SATB on one staff each, then a two-staff piano
// part (chords, two voices). Real ties, but no grace notes, no chords in
// the choir staves, and no onset where every part rests.
const LACRYMOSA = fixture('../../../static/fixtures/demo/Mozart_Lacrymosa_from_Requiem_SATB_with_piano.musicxml');
// Hand-written, a few bars of made-up notes for what Lacrymosa lacks: a
// grace note, a divisi chord inside a choir staff, and an onset where every
// part rests. Its file comment lists the bars.
const CASES = fixture('./fixtures/step-sequence-cases.musicxml');

function staffNotes(score: Score, staffIndex: number): Note[] {
	return score.staves[staffIndex].measures.flatMap((measure) => measure.notes);
}

function tiedInto(score: Score): Set<string> {
	const ids = new Set<string>();
	for (const staff of score.staves) {
		for (const measure of staff.measures) for (const note of measure.notes) if (note.tiedToId) ids.add(note.tiedToId);
	}
	return ids;
}

function strictlyIncreasing(steps: readonly PracticeStep[]): boolean {
	return steps.every((step, i) => i === 0 || step.wholes > steps[i - 1].wholes);
}

describe('buildStepSequence on a single-voice part', () => {
	const index = createOnsetIndex(LACRYMOSA);
	const soprano = buildStepSequence(LACRYMOSA, index, { staves: [0] });
	const notes = staffNotes(LACRYMOSA, 0);
	const continuations = tiedInto(LACRYMOSA);

	it('has one step per struck note: rests and tie continuations dropped', () => {
		const struck = notes.filter((note) => !note.isRest && !continuations.has(note.id));
		expect(continuations.size).toBeGreaterThan(0);
		expect(soprano).toHaveLength(struck.length);
		expect(soprano.map((step) => step.noteIds[0])).toEqual(struck.map((note) => note.id));
	});

	it('walks written onsets in order, each with its note’s pitch', () => {
		expect(strictlyIncreasing(soprano)).toBe(true);
		for (const step of soprano) {
			const note = notes.find((n) => n.id === step.noteIds[0])!;
			expect(step.wholes).toBeCloseTo(index.onsetWholes(note.id)!, 6);
			expect(step.midiPitches).toEqual([midiPitchForEngineNote(note)]);
		}
		// The soprano enters after a three-bar 4/4 introduction, on A4.
		expect(soprano[0]).toMatchObject({ wholes: 3, midiPitches: [69] });
	});

	it('never lands on a tie continuation', () => {
		for (const step of soprano) for (const id of step.noteIds) expect(continuations.has(id)).toBe(false);
	});

	it('is a list of onset groups and of sung steps', () => {
		for (const [i, step] of soprano.entries()) expect(groupIndexAt(soprano, step.wholes)).toBe(i);
		const pitchSteps: readonly PitchStep[] = soprano;
		expect(pitchSteps.every((step) => step.midiPitches.length === 1)).toBe(true);
	});
});

describe('buildStepSequence with chords and several parts', () => {
	const index = createOnsetIndex(LACRYMOSA);

	it('makes a chord one step', () => {
		// Staff 4 (the piano's right hand) has chords: every chord head
		// shares its anchor's step.
		const steps = buildStepSequence(LACRYMOSA, index, { staves: [4] });
		const notes = staffNotes(LACRYMOSA, 4);
		const stepOf = new Map(steps.flatMap((step) => step.noteIds.map((id) => [id, step] as const)));
		let chords = 0;
		for (const [i, note] of notes.entries()) {
			if (!note.chordWithPrevious || !stepOf.has(note.id)) continue;
			const anchor = notes.slice(0, i).findLast((n) => !n.chordWithPrevious)!;
			// An anchor that continues a tie is in no step, but the struck
			// head still stops at its onset.
			if (stepOf.has(anchor.id)) expect(stepOf.get(note.id)).toBe(stepOf.get(anchor.id));
			else expect(stepOf.get(note.id)!.wholes).toBeCloseTo(index.onsetWholes(anchor.id)!, 6);
			chords++;
		}
		expect(chords).toBeGreaterThan(0);
		// The piece opens on a D4 + F4 chord in the right hand.
		expect(steps[0]).toMatchObject({ wholes: 0, midiPitches: [62, 65] });
		expect(steps[0].noteIds).toHaveLength(2);
		expect(strictlyIncreasing(steps)).toBe(true);
	});

	it('merges every chosen staff into one walk', () => {
		// The soprano and the piano's left hand: different rhythms that
		// still meet on many onsets.
		const one = buildStepSequence(LACRYMOSA, index, { staves: [0] });
		const two = buildStepSequence(LACRYMOSA, index, { staves: [5] });
		const both = buildStepSequence(LACRYMOSA, index, { staves: [0, 5] });
		const union = [...new Set([...one, ...two].map((step) => step.wholes))].sort((a, b) => a - b);
		expect(union.length).toBeGreaterThan(Math.max(one.length, two.length));
		expect(both.map((step) => step.wholes)).toEqual(union);
		// A shared onset carries both parts' notes and pitches.
		const shared = both.find((step) => one.some((s) => s.wholes === step.wholes) && two.some((s) => s.wholes === step.wholes))!;
		expect(shared).toBeDefined();
		const fromOne = one.find((s) => s.wholes === shared.wholes)!;
		const fromTwo = two.find((s) => s.wholes === shared.wholes)!;
		expect(new Set(shared.noteIds)).toEqual(new Set([...fromOne.noteIds, ...fromTwo.noteIds]));
		expect(shared.midiPitches).toEqual([...new Set([...fromOne.midiPitches, ...fromTwo.midiPitches])].sort((a, b) => a - b));
	});

	it('walks every staff with no filter', () => {
		const all = buildStepSequence(LACRYMOSA, index);
		const filtered = buildStepSequence(LACRYMOSA, index, { staves: LACRYMOSA.staves.map((_, i) => i) });
		expect(LACRYMOSA.staves).toHaveLength(6);
		expect(all).toEqual(filtered);
		expect(buildStepSequence(LACRYMOSA, index, { staves: null })).toEqual(all);
	});
});

describe('buildStepSequence on the hand-written cases', () => {
	const index = createOnsetIndex(CASES);

	it('makes a divisi chord inside a choir staff one step', () => {
		// Staff 1 is the alto, which opens on an E4 + G4 `<chord/>`.
		expect(practiceParts(CASES)[1]).toEqual({ name: 'Alto', staves: [1] });
		const notes = staffNotes(CASES, 1);
		const head = notes.find((note) => note.chordWithPrevious && !note.isRest)!;
		expect(head).toBeDefined();
		const anchor = notes[notes.indexOf(head) - 1];
		const steps = buildStepSequence(CASES, index, { staves: [1] });
		expect(steps[0]).toMatchObject({ wholes: 0, noteIds: [anchor.id, head.id], midiPitches: [64, 67] });
		expect(steps.map((step) => step.wholes)).toEqual([0, 0.25, 0.5, 2.5]);
	});

	it('keeps all-rest onsets only when asked', () => {
		const sung = buildStepSequence(CASES, index);
		const withRests = buildStepSequence(CASES, index, { includeRests: true });
		const rests = withRests.filter((step) => step.midiPitches.length === 0);
		expect(rests.length).toBeGreaterThan(0);
		// Only bar 2's downbeat: in bar 3 one part always sings.
		expect(rests.map((step) => step.wholes)).toEqual([1]);
		expect(withRests).toHaveLength(sung.length + rests.length);
		expect(strictlyIncreasing(withRests)).toBe(true);
		for (const rest of rests) {
			expect(sung.some((step) => step.wholes === rest.wholes)).toBe(false);
			// Nothing is held over a rest step either.
			expect(index.notesSoundingAt(rest.wholes)).toEqual([]);
		}
	});
});

describe('buildStepSequence with grace notes', () => {
	it('skips them', () => {
		const graces = new Set(
			CASES.staves.flatMap((staff) => staff.measures.flatMap((m) => m.notes.filter((n) => n.isGrace).map((n) => n.id)))
		);
		expect(graces.size).toBeGreaterThan(0);
		const steps = buildStepSequence(CASES, createOnsetIndex(CASES));
		for (const step of steps) for (const id of step.noteIds) expect(graces.has(id)).toBe(false);
		// The first step is the soprano's A4 over the alto chord, not the G4
		// grace before it.
		expect(steps[0]).toMatchObject({ wholes: 0, midiPitches: [64, 67, 69] });
		expect(strictlyIncreasing(steps)).toBe(true);
	});
});

/** Voice 1 holds a half note tied over the barline while voice 2 strikes
 * on the downbeat, then voice 1's tie ends under a voice 2 rest. */
const TIE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
	<part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>
	<part id="P1">
		<measure number="1">
			<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
			<note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><tie type="start"/><voice>1</voice><type>half</type><notations><tied type="start"/></notations></note>
			<backup><duration>2</duration></backup>
			<note><rest/><duration>2</duration><voice>2</voice><type>half</type></note>
		</measure>
		<measure number="2">
			<note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><type>quarter</type><notations><tied type="stop"/></notations></note>
			<note><pitch><step>D</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
			<backup><duration>2</duration></backup>
			<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type></note>
			<note><rest/><duration>1</duration><voice>2</voice><type>quarter</type></note>
		</measure>
		<measure number="3">
			<note><rest/><duration>2</duration><voice>1</voice><type>half</type></note>
		</measure>
	</part>
</score-partwise>`;

describe('buildStepSequence with a tie under another voice', () => {
	const score = importMusicXml(TIE_XML);
	const index = createOnsetIndex(score);

	it('keeps only the struck note where a tie continues', () => {
		const steps = buildStepSequence(score, index);
		expect(steps.map((step) => [step.wholes, step.midiPitches])).toEqual([
			[0, [72]],
			[0.5, [64]],
			[0.75, [74]]
		]);
	});

	it('makes a rest step only of real silence', () => {
		const steps = buildStepSequence(score, index, { includeRests: true });
		// Onset 0.75 has voice 2's rest but voice 1 strikes D; onset 1 is the
		// last bar's rest.
		expect(steps.map((step) => [step.wholes, step.midiPitches])).toEqual([
			[0, [72]],
			[0.5, [64]],
			[0.75, [74]],
			[1, []]
		]);
	});

	it('gives each step its struck note\'s written length, not the tie chain', () => {
		const steps = buildStepSequence(score, index, { includeRests: true });
		expect(steps.map((step) => step.durationWholes)).toEqual([0.5, 0.25, 0.25, 0.5]);
	});
});

describe('buildStepSequence durations in a chord across voices', () => {
	const score = importMusicXml(`<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
	<part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>
	<part id="P1">
		<measure number="1">
			<attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
			<note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type></note>
			<note><chord/><pitch><step>E</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type></note>
			<note><pitch><step>D</step><octave>5</octave></pitch><duration>3</duration><voice>1</voice><type>quarter</type><dot/></note>
			<backup><duration>4</duration></backup>
			<note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice><type>half</type></note>
		</measure>
	</part>
</score-partwise>`);

	it('sounds a step as long as its longest note', () => {
		const steps = buildStepSequence(score, createOnsetIndex(score));
		expect(steps.map((step) => [step.wholes, step.durationWholes])).toEqual([
			[0, 0.5],
			[0.125, 0.375]
		]);
	});
});

/** A hidden C5 (print-object="no") between two visible notes, then a bar
 * whose only rest is hidden, then one a `<forward>` fills. */
const HIDDEN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
	<part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>
	<part id="P1">
		<measure number="1">
			<attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
			<note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
			<note print-object="no"><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
			<note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
		</measure>
		<measure number="2">
			<note print-object="no"><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/></note>
		</measure>
		<measure number="3">
			<forward><duration>3</duration><voice>1</voice></forward>
		</measure>
		<measure number="4">
			<note><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/></note>
		</measure>
	</part>
</score-partwise>`;

describe('buildStepSequence with hidden notes', () => {
	const score = importMusicXml(HIDDEN_XML);
	const index = createOnsetIndex(score);
	const hidden = new Set(staffNotes(score, 0).filter((note) => note.hidden).map((note) => note.id));

	it('never stops on a hidden note or rest', () => {
		// The hidden C5, the hidden rest and the forward's spacer.
		expect(hidden.size).toBeGreaterThanOrEqual(3);
		const steps = buildStepSequence(score, index, { includeRests: true });
		for (const step of steps) for (const id of step.noteIds) expect(hidden.has(id)).toBe(false);
		expect(steps.map((step) => [step.wholes, step.midiPitches])).toEqual([
			[0, [69]],
			[0.5, [71]],
			[2.25, []]
		]);
	});
});

describe('practiceParts', () => {
	it('lists each voice and the piano once, leaving out bracket groups', () => {
		expect(LACRYMOSA.parts.some((part) => part.staffIndices.length === 4)).toBe(true);
		expect(practiceParts(LACRYMOSA)).toEqual([
			{ name: 'Soprano', staves: [0] },
			{ name: 'Alto', staves: [1] },
			{ name: 'Tenor', staves: [2] },
			{ name: 'Bass', staves: [3] },
			{ name: 'Piano', staves: [4, 5] }
		]);
	});

	it('keeps an unnamed part, with no name', () => {
		expect(practiceParts({ parts: [{ name: ' ', staffIndices: [0] }, { staffIndices: [] }] })).toEqual([
			{ name: null, staves: [0] }
		]);
	});
});

describe('otherStavesSounding', () => {
	const index = createOnsetIndex(LACRYMOSA);
	const soprano = buildStepSequence(LACRYMOSA, index, { staves: [0] });

	it('sounds the other parts, held notes included, under a step', () => {
		const first = soprano[0];
		const others = otherStavesSounding(LACRYMOSA, index, first.wholes, [0]);
		const expected = new Set<number>();
		for (const [staffIndex, staff] of LACRYMOSA.staves.entries()) {
			if (staffIndex === 0) continue;
			for (const measure of staff.measures) {
				for (const note of measure.notes) {
					if (!index.notesSoundingAt(first.wholes).includes(note.id)) continue;
					const midi = midiPitchForEngineNote(note);
					if (midi !== null) expected.add(midi);
				}
			}
		}
		expect(others.length).toBeGreaterThan(0);
		expect(others).toEqual([...expected].sort((a, b) => a - b));
	});

	it('is empty when every staff is already the step', () => {
		expect(otherStavesSounding(LACRYMOSA, index, soprano[0].wholes, null)).toEqual([]);
	});
});

describe('pitchesSoundingAt', () => {
	// Two parts in 2/4 at divisions 2: the upper holds a C5 half note, then
	// rests; the lower moves E4 quarter, G4 eighth, eighth rest, then a B3
	// half note.
	const TWO_PARTS = importMusicXml(`<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
	<part-list>
		<score-part id="P1"><part-name>S</part-name></score-part>
		<score-part id="P2"><part-name>A</part-name></score-part>
	</part-list>
	<part id="P1">
		<measure number="1">
			<attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
			<note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>half</type></note>
		</measure>
		<measure number="2"><note><rest measure="yes"/><duration>4</duration></note></measure>
	</part>
	<part id="P2">
		<measure number="1">
			<attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
			<note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><type>quarter</type></note>
			<note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><type>eighth</type></note>
			<note><rest/><duration>1</duration><type>eighth</type></note>
		</measure>
		<measure number="2">
			<note><pitch><step>B</step><octave>3</octave></pitch><duration>4</duration><type>half</type></note>
		</measure>
	</part>
</score-partwise>`);
	const index = createOnsetIndex(TWO_PARTS);

	it('sounds every note whose span covers the moment, held ones included', () => {
		expect(pitchesSoundingAt(TWO_PARTS, index, 0)).toEqual([64, 72]);
		// The C5 struck on beat 1 is still held under the G4.
		expect(pitchesSoundingAt(TWO_PARTS, index, 0.25)).toEqual([67, 72]);
		// Between onsets: what the last onset struck still sounds.
		expect(pitchesSoundingAt(TWO_PARTS, index, 0.3)).toEqual([67, 72]);
	});

	it('rests sound nothing', () => {
		expect(pitchesSoundingAt(TWO_PARTS, index, 0.375)).toEqual([72]);
		expect(pitchesSoundingAt(TWO_PARTS, index, 0.5)).toEqual([59]);
	});

	it('leaves out the skipped staves', () => {
		expect(pitchesSoundingAt(TWO_PARTS, index, 0, [0])).toEqual([64]);
		expect(otherStavesSounding(TWO_PARTS, index, 0, [1])).toEqual([72]);
	});
});
