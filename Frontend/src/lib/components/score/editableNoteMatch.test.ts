// @vitest-environment jsdom
//
// `EditableScore` needs `DOMParser`, which the default `node` environment
// does not have. The engine is imported statically, fine in a test (the
// app loads it lazily, see `engineAdapter.ts`).

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createOnsetIndex, hitTest, importMusicXml, layoutScore, type Score } from 'notation-engine';
import { EditableScore } from '$lib/musicxml/editableScore';
import { matchEditableNotes, midiForPitch, stepEditableNote } from './editableNoteMatch';
import { midiPitchForEngineNote } from './engineAdapter';

// The bundled demo (tracked in the repo, not a gitignored fixture): SATB on
// four staves plus a two-staff piano doubling them, so unisons across parts
// are everywhere.
const LACRYMOSA = readFileSync(
	'static/fixtures/demo/Mozart_Lacrymosa_from_Requiem_SATB_with_piano.musicxml',
	'utf8'
);

/** Two parts singing the same two notes, and in the second part a second
 * voice doubling the first on one staff: every onset + pitch here is
 * ambiguous on its own. */
const UNISONS = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Soprano</part-name></score-part>
    <score-part id="P2"><part-name>Alto</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
      <backup><duration>2</duration></backup>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type></note>
      <note><rest/><duration>1</duration><voice>2</voice><type>quarter</type></note>
    </measure>
  </part>
</score-partwise>`;

function match(xml: string, editable = new EditableScore(xml)) {
	const score = importMusicXml(xml);
	const onsets = createOnsetIndex(score);
	return { score, editable, result: matchEditableNotes(score, (id) => onsets.onsetWholes(id), editable) };
}

function engineNote(score: Score, id: string) {
	for (const staff of score.staves)
		for (const measure of staff.measures)
			for (const note of measure.notes) if (note.id === id) return { staff: staff.index, note };
	throw new Error('no note ' + id);
}

describe('matchEditableNotes', () => {
	it('pairs every drawn note of the demo with a MusicXML note of the same pitch', () => {
		const { score, editable, result } = match(LACRYMOSA);
		const drawable = editable.list().filter((n) => !n.isGrace);
		expect(result.editableToEngine.size).toBe(drawable.length);
		const slots = editable.staffSlots();
		for (const [index, id] of result.editableToEngine) {
			const ours = editable.get(index)!;
			const { staff, note } = engineNote(score, id);
			expect(slots[staff]).toEqual({ partId: ours.partId, staff: ours.staff });
			expect(midiPitchForEngineNote(note)).toBe(ours.isRest ? null : midiForPitch(ours.pitch));
		}
		// One to one.
		expect(result.engineToEditable.size).toBe(result.editableToEngine.size);
	});

	it('keeps unisons apart across parts and across voices on one staff', () => {
		const { score, editable, result } = match(UNISONS);
		const notes = editable.list();
		expect(result.editableToEngine.size).toBe(notes.length);
		for (const [index, id] of result.editableToEngine) {
			const ours = notes[index];
			const { staff, note } = engineNote(score, id);
			expect(staff).toBe(ours.partId === 'P1' ? 0 : 1);
			expect(note.voice).toBe(Number(ours.voice));
		}
	});

	it('still finds the edited note after a re-render of the edited score', () => {
		const editable = new EditableScore(UNISONS);
		const alto = editable.list().find((n) => n.partId === 'P2' && n.voice === '2' && !n.isRest)!;
		editable.transpose(alto.index, 1);
		const { score, result } = match(editable.serialize(), editable);
		const id = result.editableToEngine.get(alto.index)!;
		const { staff, note } = engineNote(score, id);
		expect(staff).toBe(1);
		expect(note.voice).toBe(2);
		expect(midiPitchForEngineNote(note)).toBe(65); // E4 + 1 = F4
	});
});

// The editor's tap path is the engine's `hitTest` (EngineScoreView adds
// only the container transform, covered by the review-editor e2e spec). A
// past renderer picked the note before the tapped one; this pins that a tap
// on a head's centre lands on that head, or on one the engine drew on top of
// it, never on a neighbour. In the demo that exception is a handful of
// piano right-hand spots where a voice-2 head or rest overlaps voice 1's.
describe('engine hit test on the demo', () => {
	it('a tap on any head selects that head', () => {
		const score = importMusicXml(LACRYMOSA);
		const layout = layoutScore(score, { systemWidthPx: 900 });
		const laidOut = layout.measures.flatMap((m) => m.notes);
		let overlapped = 0;
		for (const laid of laidOut) {
			const { x, y, width, height } = laid.bounds;
			const hit = hitTest(layout, x + width / 2, y + height / 2);
			expect(hit).not.toBeNull();
			if (hit!.noteId === laid.id) continue;
			overlapped++;
			const other = laidOut.find((n) => n.id === hit!.noteId)!;
			// Drawn over the tapped head: they share most of its box.
			expect(Math.abs(other.bounds.x - x)).toBeLessThan(width / 2);
			expect(Math.abs(other.bounds.y - y)).toBeLessThan(height / 2);
		}
		expect(laidOut.length).toBeGreaterThan(1000);
		expect(overlapped).toBeLessThan(laidOut.length / 100);
	});
});

describe('stepEditableNote', () => {
	it('walks one voice of one staff, skipping chord members', () => {
		const xml = UNISONS.replace(
			'<note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>\n    </measure>\n  </part>\n  <part id="P2">',
			'<note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>' +
				'<note><chord/><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>\n    </measure>\n  </part>\n  <part id="P2">'
		);
		const notes = new EditableScore(xml).list();
		expect(notes[2].isChord).toBe(true);
		expect(stepEditableNote(notes, 0, 1)).toBe(1);
		expect(stepEditableNote(notes, 1, 1)).toBeNull(); // the chord's A4 is skipped, then P2
		expect(stepEditableNote(notes, 1, -1)).toBe(0);
		// P2 voice 2: E4 then the rest.
		const e4 = notes.findIndex((n) => n.partId === 'P2' && n.voice === '2');
		expect(stepEditableNote(notes, e4, 1)).toBe(e4 + 1);
		expect(stepEditableNote(notes, e4, -1)).toBeNull();
	});
});
