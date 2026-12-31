// @vitest-environment jsdom
//
// F14 task 3c: unit coverage for the key-signature, clef, and per-note
// accidental edits on `EditableScore`. These mutate the parsed MusicXML
// `Document` in place, so the assertions re-parse `serialize()` output and
// inspect the DOM rather than string-matching the serializer's whitespace.
// `jsdom` supplies `DOMParser` / `XMLSerializer`, which the default `node`
// test environment does not.

import { describe, expect, it } from 'vitest';
import { EditableScore, sameClef } from './editableScore';
import { EditHistory } from './editHistory';
import { importMusicXml } from 'notation-engine';
import { printedMeasureNumber } from '$lib/components/score/engineAdapter';

/** 1 part, 2 measures. Measure 0 carries a full `<attributes>` (divisions,
 * key of 0, 4/4, treble clef); measure 1 is bare (notes only), the shape a
 * mid-piece key/clef change has to build an `<attributes>` for. Note indices:
 * 0-3 in measure 0, 4-7 in measure 1, with note 7 a rest. */
const ONE_PART = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Music</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><rest/><duration>1</duration><type>quarter</type></note>
    </measure>
  </part>
</score-partwise>`;

/** Measure 1 here already has an `<attributes>` (a meter change) with
 * `<divisions>` and `<time>` but no `<key>`, so a mid-piece key insert has to
 * land the new `<key>` between them. */
const ONE_PART_MID_METER = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Music</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure>
    <measure number="2">
      <attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure>
  </part>
</score-partwise>`;

/** 2 parts, 2 measures each: a key change must reach both parts. */
const TWO_PARTS = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>One</part-name></score-part>
    <score-part id="P2"><part-name>Two</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>E</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

/** A 2-staff part (piano): `<staves>2</staves>` plus a numbered `<clef>` per
 * staff, so clef edits must use and match the `number` attribute. Note
 * indices: 0 = staff 1 / m0, 1 = staff 2 / m0, 2 = staff 1 / m1,
 * 3 = staff 2 / m1. */
const TWO_STAVES = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>4</duration><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

/** A 2-staff part whose `<clef>`s carry NO `number` attribute (some OMR output
 * does this): they must be read positionally: 1st -> staff 1 (treble),
 * 2nd -> staff 2 (bass). */
const TWO_STAVES_UNNUMBERED = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <staves>2</staves>
        <clef><sign>G</sign><line>2</line></clef>
        <clef><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>4</duration><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

/** Measure 0 has an `<attributes>` with no `<key>` at all. */
const NO_KEY = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Music</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

/** F17: the real PlayScore / ReadScoreLib shape. A 2-staff part whose opening
 * clefs are split across consecutive `<attributes>` blocks in DESCENDING
 * `number` order (staff 2's F clef first, staff 1's G clef second). Per the
 * `number`s this is normal piano layout, but OSMD would read the clefs by
 * document order and draw bass on top; construction must reorder them to
 * ascending. */
const TWO_STAVES_SPLIT_CLEFS_DESC = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>24</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <attributes>
        <clef number="1"><sign>G</sign><line>2</line></clef>
      </attributes>
      <attributes>
        <key><fifths>-4</fifths></key>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><type>whole</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>96</duration><type>whole</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>96</duration><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

/** Control for F17: the same split-across-`<attributes>` layout but the opening
 * clefs are ALREADY in ascending `number` order, so construction must leave the
 * order untouched. */
const TWO_STAVES_SPLIT_CLEFS_ASC = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>24</divisions>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
      </attributes>
      <attributes>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><type>whole</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>96</duration><type>whole</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>96</duration><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

/** 1 part, 5 one-bar measures, treble at m0: room for a clef range with bars
 * on both sides of it. Note index N sits in measure N. */
const FIVE_BARS = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2"><note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure>
    <measure number="3"><note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure>
    <measure number="4"><note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure>
    <measure number="5"><note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure>
  </part>
</score-partwise>`;

const reparse = (xml: string): Document =>
	new DOMParser().parseFromString(xml, 'application/xml');
const childTags = (el: Element): string[] => Array.from(el.children).map((c) => c.tagName);
const roundTrip = (score: EditableScore): Document => reparse(score.serialize());
const measures = (doc: Document): Element[] =>
	Array.from(doc.querySelectorAll('part[id="P1"] > measure'));

describe('EditableScore.setAccidental', () => {
	it('writes <alter> and <accidental> in DTD child order', () => {
		const score = new EditableScore(ONE_PART);
		expect(score.setAccidental(0, 1)).toBe(true);

		const note = roundTrip(score).querySelectorAll('note')[0];
		const pitch = note.querySelector('pitch')!;
		expect(childTags(pitch)).toEqual(['step', 'alter', 'octave']);
		expect(pitch.querySelector('alter')!.textContent).toBe('1');

		const tags = childTags(note);
		expect(tags).toContain('accidental');
		expect(tags.indexOf('accidental')).toBeGreaterThan(tags.indexOf('type'));
		expect(note.querySelector('accidental')!.textContent).toBe('sharp');
	});

	it('clearing to natural removes <alter> but writes <accidental>natural', () => {
		const score = new EditableScore(ONE_PART);
		score.setAccidental(0, -2);
		expect(score.setAccidental(0, 0)).toBe(true);

		const note = roundTrip(score).querySelectorAll('note')[0];
		expect(note.querySelector('pitch > alter')).toBeNull();
		expect(childTags(note.querySelector('pitch')!)).toEqual(['step', 'octave']);
		expect(note.querySelector('accidental')!.textContent).toBe('natural');
	});

	it('refuses a rest, an out-of-range alter, and a no-op', () => {
		const score = new EditableScore(ONE_PART);
		expect(score.setAccidental(7, 1)).toBe(false); // note 7 is a rest
		expect(score.setAccidental(0, 3)).toBe(false); // outside -2..2
		expect(score.setAccidental(0, 0)).toBe(false); // already natural / no alter
		// none of the refusals touched the DOM
		expect(score.serialize()).toBe(new EditableScore(ONE_PART).serialize());
	});
});

describe('EditableScore.setKey', () => {
	it('rewrites the existing <key> in measure 0 in place', () => {
		const score = new EditableScore(ONE_PART);
		expect(score.setKey(0, 2)).toBe(true);

		const attrs = measures(roundTrip(score))[0].querySelectorAll(':scope > attributes');
		expect(attrs.length).toBe(1);
		expect(attrs[0].querySelectorAll(':scope > key').length).toBe(1);
		expect(attrs[0].querySelector('key > fifths')!.textContent).toBe('2');
	});

	it('inserts a mid-piece key change with <attributes> at measure start', () => {
		const score = new EditableScore(ONE_PART);
		expect(score.setKey(4, 3)).toBe(true);

		const m1 = measures(roundTrip(score))[1];
		expect(childTags(m1)[0]).toBe('attributes');
		const key = m1.querySelector(':scope > attributes > key')!;
		expect(key.hasAttribute('number')).toBe(false);
		expect(key.querySelector('fifths')!.textContent).toBe('3');
		// measure 0 is untouched
		expect(measures(roundTrip(score))[0].querySelector('key > fifths')!.textContent).toBe('0');
	});

	it('inserts the new <key> before <time> when the measure already has <attributes>', () => {
		const score = new EditableScore(ONE_PART_MID_METER);
		expect(score.setKey(1, 4)).toBe(true);

		const attrs = measures(roundTrip(score))[1].querySelector(':scope > attributes')!;
		expect(childTags(attrs)).toEqual(['divisions', 'key', 'time']);
		expect(attrs.querySelector('key > fifths')!.textContent).toBe('4');
	});

	it('refuses a no-op and an out-of-range fifths', () => {
		const score = new EditableScore(ONE_PART);
		expect(score.setKey(0, 0)).toBe(false);
		expect(score.setKey(0, 8)).toBe(false);
		expect(score.serialize()).toBe(new EditableScore(ONE_PART).serialize());
	});
});

describe('EditableScore.setClefRange', () => {
	const signAt = (m: Element): string | null =>
		m.querySelector(':scope > attributes > clef > sign')?.textContent ?? null;

	it('sets the clef at the range start and restores the prior clef after the end', () => {
		const score = new EditableScore(FIVE_BARS);
		expect(score.setClefRange('P1', 1, 1, 3, { sign: 'F', line: 4 })).toBe(true);

		const ms = measures(roundTrip(score));
		expect(signAt(ms[1])).toBe('F'); // range start -> bass
		expect(ms[2].querySelector(':scope > attributes > clef')).toBeNull(); // rides through
		expect(signAt(ms[4])).toBe('G'); // end + 1 -> restored to treble
		expect(score.clefAtMeasure('P1', 1, 2)).toEqual({ sign: 'F', line: 4 });
		expect(score.clefAtMeasure('P1', 1, 4)).toEqual({ sign: 'G', line: 2 });
		expect(score.clefAtMeasure('P1', 1, 0)).toEqual({ sign: 'G', line: 2 });
	});

	it('normalizes a start > end range', () => {
		const score = new EditableScore(FIVE_BARS);
		expect(score.setClefRange('P1', 1, 3, 1, { sign: 'F', line: 4 })).toBe(true);
		const ms = measures(roundTrip(score));
		expect(signAt(ms[1])).toBe('F');
		expect(signAt(ms[4])).toBe('G');
	});

	it('adds no restoring clef when the range reaches the last measure', () => {
		const score = new EditableScore(FIVE_BARS);
		expect(score.setClefRange('P1', 1, 2, 4, { sign: 'C', line: 3 })).toBe(true);
		const ms = measures(roundTrip(score));
		expect(signAt(ms[2])).toBe('C');
		expect(ms[3].querySelector(':scope > attributes > clef')).toBeNull();
		expect(ms[4].querySelector(':scope > attributes > clef')).toBeNull();
	});

	it('rewrites the initial clef in place for a range starting at measure 0', () => {
		const score = new EditableScore(FIVE_BARS);
		expect(score.setClefRange('P1', 1, 0, 1, { sign: 'F', line: 4 })).toBe(true);
		const ms = measures(roundTrip(score));
		const m0clefs = ms[0].querySelectorAll(':scope > attributes > clef');
		expect(m0clefs.length).toBe(1);
		expect(m0clefs[0].querySelector('sign')!.textContent).toBe('F');
		expect(signAt(ms[2])).toBe('G'); // restored after the range
	});

	it('writes and matches the number attribute on a multi-staff part, leaving the other staff alone', () => {
		const score = new EditableScore(TWO_STAVES);
		expect(score.setClefRange('P1', 2, 0, 0, { sign: 'C', line: 3 })).toBe(true);

		const mm = roundTrip(score).querySelectorAll('part > measure');
		expect(mm[0].querySelector(':scope > attributes > clef[number="2"] > sign')!.textContent).toBe(
			'C'
		);
		// staff 1 untouched at m0
		expect(mm[0].querySelector(':scope > attributes > clef[number="1"] > sign')!.textContent).toBe(
			'G'
		);
		// m1 restores staff 2 to F/4, still numbered
		const m1clef2 = mm[1].querySelector(':scope > attributes > clef[number="2"]')!;
		expect(m1clef2.querySelector('sign')!.textContent).toBe('F');
		expect(m1clef2.getAttribute('number')).toBe('2');
		// staff 1 gets no restoring clef
		expect(mm[1].querySelector(':scope > attributes > clef[number="1"]')).toBeNull();
	});

	it('removes a stray mid-range clef change for that staff and preserves what rendered after', () => {
		const score = new EditableScore(FIVE_BARS);
		expect(score.setClefRange('P1', 1, 2, 4, { sign: 'F', line: 4 })).toBe(true); // stray bass at m2
		expect(score.setClefRange('P1', 1, 1, 3, { sign: 'C', line: 3 })).toBe(true);

		const ms = measures(roundTrip(score));
		expect(signAt(ms[1])).toBe('C'); // range start
		expect(ms[2].querySelector(':scope > attributes > clef')).toBeNull(); // stray gone
		expect(signAt(ms[4])).toBe('F'); // bar 4 still renders as the stray had it
	});

	it('refuses a no-op range without mutating', () => {
		const score = new EditableScore(FIVE_BARS);
		const before = score.serialize();
		expect(score.setClefRange('P1', 1, 1, 3, { sign: 'G', line: 2 })).toBe(false);
		expect(score.setClefRange('P1', 1, 0, 4, { sign: 'G', line: 2 })).toBe(false);
		expect(score.serialize()).toBe(before);
	});

	it('refuses an unknown part or an out-of-range / non-integer index', () => {
		const score = new EditableScore(FIVE_BARS);
		expect(score.setClefRange('P9', 1, 0, 1, { sign: 'F', line: 4 })).toBe(false);
		expect(score.setClefRange('P1', 1, -1, 2, { sign: 'F', line: 4 })).toBe(false);
		expect(score.setClefRange('P1', 1, 2, 99, { sign: 'F', line: 4 })).toBe(false);
		expect(score.setClefRange('P1', 1, 1.5, 3, { sign: 'F', line: 4 })).toBe(false);
	});

	it('measureCount reports the longest part', () => {
		expect(new EditableScore(FIVE_BARS).measureCount()).toBe(5);
		expect(new EditableScore(TWO_STAVES).measureCount()).toBe(2);
	});

	it('resolves and edits per staff when the clefs carry no number attribute', () => {
		const score = new EditableScore(TWO_STAVES_UNNUMBERED);
		// positional: 1st clef -> staff 1 (treble), 2nd -> staff 2 (bass)
		expect(score.clefAtMeasure('P1', 1, 0)).toEqual({ sign: 'G', line: 2 });
		expect(score.clefAtMeasure('P1', 2, 0)).toEqual({ sign: 'F', line: 4 });

		// editing staff 2 rewrites the 2nd clef in place: no third clef added
		expect(score.setClefRange('P1', 2, 0, 0, { sign: 'C', line: 3 })).toBe(true);
		const attrs = measures(roundTrip(score))[0].querySelector(':scope > attributes')!;
		const clefs = attrs.querySelectorAll(':scope > clef');
		expect(clefs.length).toBe(2);
		expect(clefs[0].querySelector('sign')!.textContent).toBe('G'); // staff 1 untouched
		expect(clefs[1].querySelector('sign')!.textContent).toBe('C'); // staff 2 -> alto
		expect(score.clefAtMeasure('P1', 1, 0)).toEqual({ sign: 'G', line: 2 });
		// restore of the prior staff-2 clef lands in measure 2
		expect(score.clefAtMeasure('P1', 2, 1)).toEqual({ sign: 'F', line: 4 });
	});
});

describe('EditableScore.keyAt / clefAt', () => {
	it('reports the in-effect key, including after a mid-piece change', () => {
		const score = new EditableScore(ONE_PART);
		expect(score.keyAt(0)).toBe(0);
		expect(score.keyAt(4)).toBe(0);

		expect(score.setKey(4, 5)).toBe(true);
		expect(score.keyAt(4)).toBe(5); // measure 1 onward
		expect(score.keyAt(0)).toBe(0); // measure 0 unchanged
	});

	it('returns null when the score declares no key at all', () => {
		expect(new EditableScore(NO_KEY).keyAt(0)).toBeNull();
	});

	it('reports the in-effect clef per staff, including after a mid-piece change', () => {
		const score = new EditableScore(TWO_STAVES);
		expect(score.clefAt(0)).toEqual({ sign: 'G', line: 2 }); // staff 1
		expect(score.clefAt(1)).toEqual({ sign: 'F', line: 4 }); // staff 2

		expect(score.setClefRange('P1', 2, 1, 1, { sign: 'C', line: 4 })).toBe(true); // staff 2, measure 1
		expect(score.clefAt(3)).toEqual({ sign: 'C', line: 4 });
		expect(score.clefAt(1)).toEqual({ sign: 'F', line: 4 }); // measure 0 unchanged
		expect(score.clefAt(2)).toEqual({ sign: 'G', line: 2 }); // staff 1 unaffected
	});
});

describe('EditableScore.normalizeOpeningClefOrder (F17)', () => {
	/** Flat list of every `<clef>` under measure N (1-based) of part P1, in
	 * document order across all of that measure's `<attributes>`. */
	const clefsInMeasure = (doc: Document, oneBasedMeasure: number): Element[] =>
		Array.from(measures(doc)[oneBasedMeasure - 1].querySelectorAll('clef'));

	it('reorders opening split-across-<attributes> clefs into ascending number order', () => {
		const score = new EditableScore(TWO_STAVES_SPLIT_CLEFS_DESC);
		const out = roundTrip(score);
		const clefs = clefsInMeasure(out, 1);
		expect(clefs.map((c) => c.getAttribute('number'))).toEqual(['1', '2']);
		expect(clefs[0].querySelector('sign')!.textContent).toBe('G');
		expect(clefs[1].querySelector('sign')!.textContent).toBe('F');
	});

	it('keeps both <attributes> slots, one <clef> each, and leaves the rest alone', () => {
		const score = new EditableScore(TWO_STAVES_SPLIT_CLEFS_DESC);
		const attrs = Array.from(measures(roundTrip(score))[0].querySelectorAll(':scope > attributes'));
		expect(attrs.length).toBe(3);

		const clef0 = attrs[0].querySelectorAll(':scope > clef');
		const clef1 = attrs[1].querySelectorAll(':scope > clef');
		expect(clef0.length).toBe(1);
		expect(clef1.length).toBe(1);
		expect(clef0[0].getAttribute('number')).toBe('1');
		expect(clef0[0].querySelector('sign')!.textContent).toBe('G');
		expect(clef1[0].getAttribute('number')).toBe('2');
		expect(clef1[0].querySelector('sign')!.textContent).toBe('F');

		// untouched neighbours: <divisions>/<time>/<staves> in the first block,
		// <key> alone in the third
		expect(childTags(attrs[0])).toEqual(['divisions', 'time', 'staves', 'clef']);
		expect(childTags(attrs[2])).toEqual(['key']);
		// no stray comment nodes left from the reorder markers
		expect(score.serialize()).not.toContain('clef-slot');
	});

	it('regression: the by-number clef readers still resolve each staff', () => {
		const score = new EditableScore(TWO_STAVES_SPLIT_CLEFS_DESC);
		expect(score.clefAtMeasure('P1', 1, 0)).toEqual({ sign: 'G', line: 2 });
		expect(score.clefAtMeasure('P1', 2, 0)).toEqual({ sign: 'F', line: 4 });
	});

	it('leaves a single unnumbered opening clef untouched', () => {
		const score = new EditableScore(ONE_PART);
		const clefs = clefsInMeasure(roundTrip(score), 1);
		expect(clefs.length).toBe(1);
		expect(clefs[0].querySelector('sign')!.textContent).toBe('G');
		expect(clefs[0].querySelector('line')!.textContent).toBe('2');
	});

	it('round-trips an already-ascending split-clef layout with order unchanged', () => {
		const score = new EditableScore(TWO_STAVES_SPLIT_CLEFS_ASC);
		const clefs = clefsInMeasure(roundTrip(score), 1);
		expect(clefs.map((c) => c.getAttribute('number'))).toEqual(['1', '2']);
		expect(clefs.map((c) => c.querySelector('sign')!.textContent)).toEqual(['G', 'F']);
	});
});

describe('EditableScore.exportMusicXml', () => {
	it('prepends the XML declaration and a partwise DOCTYPE, and stays parseable', () => {
		const score = new EditableScore(ONE_PART);
		score.transpose(0, 2);
		const out = score.exportMusicXml();

		expect(out.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
		expect(out).toContain('<!DOCTYPE score-partwise PUBLIC');
		expect(out.endsWith('\n')).toBe(true);

		const doc = reparse(out);
		expect(doc.querySelector('parsererror')).toBeNull();
		expect(doc.querySelectorAll('note').length).toBe(8);
		// the edit is carried through
		expect(doc.querySelectorAll('note')[0].querySelector('pitch > step')!.textContent).toBe('D');
	});

	it('does not add a second DOCTYPE when the serialized tree already carries one', () => {
		const withDoctype = ONE_PART.replace(
			'<score-partwise version="4.0">',
			'<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="4.0">'
		);
		const out = new EditableScore(withDoctype).exportMusicXml();
		expect(out.match(/<!DOCTYPE/g)?.length ?? 0).toBe(1);
	});

	it('writes one declaration when the serializer keeps the original (Chrome does)', () => {
		const score = new EditableScore(ONE_PART);
		// Chrome's `XMLSerializer` output for a parsed document with a prolog.
		score.serialize = () =>
			'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd"><score-partwise version="3.1"><part-list/></score-partwise>';
		const out = score.exportMusicXml();
		expect(out.match(/<\?xml/g)).toHaveLength(1);
		expect(out.match(/<!DOCTYPE/g)).toHaveLength(1);
		expect(reparse(out).querySelector('parsererror')).toBeNull();
	});
});

// F16: measure-level structural edits: filling a failed-OMR-page seam.
const p2measures = (doc: Document): Element[] =>
	Array.from(doc.querySelectorAll('part[id="P2"] > measure'));

describe('EditableScore.insertMeasures', () => {
	it('adds full-measure-rest bars after the index and renumbers 1..N', () => {
		const score = new EditableScore(ONE_PART); // 1 part, 2 bars, 4/4, divisions 1
		expect(score.insertMeasures(0, 2)).toBe(true);

		const doc = roundTrip(score);
		const bars = measures(doc);
		expect(bars.map((m) => m.getAttribute('number'))).toEqual(['1', '2', '3', '4']);
		// The two inserted bars each hold one whole-measure rest of a full bar.
		for (const idx of [1, 2]) {
			const rest = bars[idx].querySelector('note > rest');
			expect(rest?.getAttribute('measure')).toBe('yes');
			expect(bars[idx].querySelector('note > duration')?.textContent).toBe('4');
		}
	});

	it('inserts before the first bar when afterMeasureIndex is -1', () => {
		const score = new EditableScore(ONE_PART);
		expect(score.insertMeasures(-1, 1)).toBe(true);
		expect(measures(roundTrip(score))).toHaveLength(3);
	});

	it('reaches every part, keeping them the same length', () => {
		const score = new EditableScore(TWO_PARTS);
		expect(score.insertMeasures(0, 1)).toBe(true);
		const doc = roundTrip(score);
		expect(measures(doc)).toHaveLength(3);
		expect(p2measures(doc)).toHaveLength(3);
	});

	it('refuses count < 1 or an out-of-range index, without mutating', () => {
		const score = new EditableScore(ONE_PART);
		expect(score.insertMeasures(0, 0)).toBe(false);
		expect(score.insertMeasures(5, 1)).toBe(false);
		expect(score.insertMeasures(-2, 1)).toBe(false);
		expect(measures(roundTrip(score))).toHaveLength(2);
	});
});

// The review page's bar tools: what a delete must keep, ties across the
// cut, a range delete, and a pickup's numbering.
describe('EditableScore bar tools: deleteMeasures and the opening attributes', () => {
	/** 1 part, 4 bars at divisions 2: bar 0 opens with everything, bar 2
	 * changes key and time, bar 3 is bare. Bar 1 ties its last note into
	 * bar 2's first. */
	const FOUR_BARS = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Music</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <print new-page="yes"><page-layout><page-height>1000</page-height></page-layout></print>
      <attributes>
        <divisions>2</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>8</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>8</duration><tie type="start"/><type>whole</type><notations><tied type="start"/></notations></note>
    </measure>
    <measure number="3">
      <print new-page="yes"/>
      <attributes>
        <key><fifths>2</fifths></key>
        <time><beats>3</beats><beat-type>4</beat-type></time>
      </attributes>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>6</duration><tie type="stop"/><type>half</type><dot/><notations><tied type="stop"/></notations></note>
    </measure>
    <measure number="4">
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>6</duration><type>half</type><dot/></note>
    </measure>
  </part>
</score-partwise>`;

	/** A 2-staff part, clefs numbered: deleting its first bar must keep both. */
	const PIANO = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions><staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><staff>2</staff></note>
    </measure>
    <measure number="2">
      <attributes><clef number="2"><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

	/** A pickup (implicit, number 0) then two full 2/4 bars. */
	const PICKUP = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Music</part-name></score-part></part-list>
  <part id="P1">
    <measure number="0" implicit="yes">
      <attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><type>eighth</type></note>
    </measure>
    <measure number="1">
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>half</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><type>half</type></note>
    </measure>
  </part>
</score-partwise>`;

	const attrs = (bar: Element) => bar.querySelector(':scope > attributes');
	const at = (bar: Element, selector: string) => attrs(bar)?.querySelector(selector)?.textContent ?? null;

	it('deleting bar 1 moves its divisions, key, time and clef into the new first bar', () => {
		const score = new EditableScore(FOUR_BARS);
		expect(score.deleteMeasure(0)).toBe(true);
		const first = measures(roundTrip(score))[0];
		expect(at(first, 'divisions')).toBe('2');
		expect(at(first, 'key > fifths')).toBe('0');
		expect(at(first, 'time > beats')).toBe('4');
		expect(at(first, 'clef > sign')).toBe('G');
		expect(childTags(attrs(first)!)).toEqual(['divisions', 'key', 'time', 'clef']);
		// The page layout came along too.
		expect(first.querySelector(':scope > print > page-layout')).not.toBeNull();
	});

	it('deleting a bar with a key and time change keeps the change for what follows', () => {
		const score = new EditableScore(FOUR_BARS);
		expect(score.deleteMeasure(2)).toBe(true);
		const bars = measures(roundTrip(score));
		expect(bars).toHaveLength(3);
		expect(at(bars[2], 'key > fifths')).toBe('2');
		expect(at(bars[2], 'time > beats')).toBe('3');
		// Its page break moved onto the bar after it.
		expect(bars[2].querySelector(':scope > print')?.getAttribute('new-page')).toBe('yes');
	});

	it('a range carries the last value its bars set', () => {
		const score = new EditableScore(FOUR_BARS);
		// Bars 1..2 carry key 0 then key 2; bar 3 (next) is bare, so it gets
		// the last value set, key 2.
		expect(score.deleteMeasures(1, 2)).toBe(true);
		const bars = measures(roundTrip(score));
		expect(at(bars[1], 'key > fifths')).toBe('2');
		expect(attrs(bars[1])!.querySelectorAll('key')).toHaveLength(1);
	});

	it('keeps each staff its clef on a multi-staff part, numbered', () => {
		const score = new EditableScore(PIANO);
		expect(score.deleteMeasure(0)).toBe(true);
		// Staff 2's own clef change in the (new) first bar wins; staff 1
		// comes from the deleted bar.
		expect(score.clefAtMeasure('P1', 1, 0)).toEqual({ sign: 'G', line: 2 });
		expect(score.clefAtMeasure('P1', 2, 0)).toEqual({ sign: 'G', line: 2 });
		const first = measures(roundTrip(score))[0];
		expect(at(first, 'staves')).toBe('2');
		expect(at(first, 'divisions')).toBe('1');
		expect(Array.from(attrs(first)!.querySelectorAll('clef')).map((c) => c.getAttribute('number')).sort()).toEqual([
			'1',
			'2'
		]);
	});

	it('strips a tie start left pointing at a deleted bar, and its orphaned stop', () => {
		const score = new EditableScore(FOUR_BARS);
		expect(score.deleteMeasure(1)).toBe(true); // the bar the tie starts in
		let bars = measures(roundTrip(score));
		expect(bars[1].querySelector('tie, tied')).toBeNull();
		expect(bars[1].querySelector('notations')).toBeNull();

		const other = new EditableScore(FOUR_BARS);
		expect(other.deleteMeasure(2)).toBe(true); // the bar the tie stops in
		bars = measures(roundTrip(other));
		expect(bars[1].querySelector('tie, tied')).toBeNull();
	});

	it('keeps a tie that starts and stops inside one remaining bar', () => {
		const score = new EditableScore(`<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/></note>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/></note>
    </measure>
    <measure number="2"><note><rest/><duration>2</duration></note></measure>
  </part>
</score-partwise>`);
		expect(score.deleteMeasure(1)).toBe(true);
		expect(measures(roundTrip(score))[0].querySelectorAll('tie')).toHaveLength(2);
	});

	it('deleteMeasures takes either order, all or nothing, and never empties a part', () => {
		const score = new EditableScore(FOUR_BARS);
		expect(score.deleteMeasures(0, 3)).toBe(false); // every bar
		expect(score.deleteMeasures(2, 4)).toBe(false); // past the end
		expect(score.deleteMeasures(-1, 0)).toBe(false);
		expect(measures(roundTrip(score))).toHaveLength(4);
		expect(score.deleteMeasures(2, 1)).toBe(true);
		const bars = measures(roundTrip(score));
		expect(bars.map((b) => b.getAttribute('number'))).toEqual(['1', '2']);
	});

	it('inserting before bar 1 moves its opening attributes into the new first bar', () => {
		const score = new EditableScore(FOUR_BARS);
		expect(score.insertMeasures(-1, 2)).toBe(true);
		const bars = measures(roundTrip(score));
		expect(bars).toHaveLength(6);
		expect(at(bars[0], 'divisions')).toBe('2');
		expect(at(bars[0], 'clef > sign')).toBe('G');
		expect(attrs(bars[0])?.parentElement?.firstElementChild?.tagName).toBe('print');
		expect(attrs(bars[2])).toBeNull();
		// The new bars' rests are a whole 4/4 bar at divisions 2.
		expect(bars[0].querySelector('note > duration')?.textContent).toBe('8');
		expect(bars[1].querySelector('note > duration')?.textContent).toBe('8');
		// Divisions comes before every note in document order.
		const first = roundTrip(score).querySelector('part > measure > *:not(print)');
		expect(first?.tagName).toBe('attributes');
	});

	it('renumbering keeps a pickup at 0', () => {
		const score = new EditableScore(PICKUP);
		expect(score.insertMeasures(1, 1)).toBe(true);
		expect(measures(roundTrip(score)).map((b) => b.getAttribute('number'))).toEqual(['0', '1', '2', '3']);
		expect(score.deleteMeasure(2)).toBe(true);
		expect(measures(roundTrip(score)).map((b) => b.getAttribute('number'))).toEqual(['0', '1', '2']);
		// The pickup itself gone: the first full bar is bar 1 again.
		expect(score.deleteMeasure(0)).toBe(true);
		expect(measures(roundTrip(score)).map((b) => b.getAttribute('number'))).toEqual(['1', '2']);
	});

	/** An excerpt: three 2/4 bars numbered from 37, optionally behind a
	 * pickup labelled 36. */
	const excerpt = (pickup: boolean) => `<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">${
		pickup
			? `
    <measure number="36" implicit="yes">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><rest/><duration>1</duration></note>
    </measure>`
			: ''
	}
    <measure number="37">${pickup ? '' : '<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>'}<note><rest/><duration>2</duration></note></measure>
    <measure number="38"><note><rest/><duration>2</duration></note></measure>
    <measure number="39"><note><rest/><duration>2</duration></note></measure>
  </part>
</score-partwise>`;
	const numbers = (score: EditableScore) => measures(roundTrip(score)).map((b) => b.getAttribute('number'));

	it('renumbering keeps an excerpt counting from its own first bar', () => {
		const score = new EditableScore(excerpt(false));
		expect(score.insertMeasures(0, 1)).toBe(true);
		expect(numbers(score)).toEqual(['37', '38', '39', '40']);
		expect(score.deleteMeasure(0)).toBe(true); // the first bar itself
		expect(numbers(score)).toEqual(['37', '38', '39']);
		expect(score.insertMeasures(-1, 2)).toBe(true);
		expect(numbers(score)).toEqual(['37', '38', '39', '40', '41']);
	});

	it('an excerpt\'s pickup keeps its label and the count goes on from the first full bar', () => {
		const score = new EditableScore(excerpt(true));
		expect(score.deleteMeasure(1)).toBe(true);
		expect(numbers(score)).toEqual(['36', '37', '38']);
		expect(score.insertMeasures(0, 1)).toBe(true);
		expect(numbers(score)).toEqual(['36', '37', '38', '39']);
		// Inserted before it, the pickup is an ordinary bar and the count
		// starts at the old first full bar's number.
		expect(score.insertMeasures(-1, 1)).toBe(true);
		expect(numbers(score)).toEqual(['37', '38', '39', '40', '41']);
	});

	it('a first bar numbered 0 without implicit keeps counting from 0', () => {
		const score = new EditableScore(PICKUP.replace(' implicit="yes"', ''));
		expect(score.insertMeasures(2, 1)).toBe(true);
		expect(numbers(score)).toEqual(['0', '1', '2', '3']);
	});

	/** Four 2/4 bars, bar 2 split at a repeat: its second half is an
	 * uncounted "2a", and an "X1" (MuseScore's label for a bar excluded
	 * from the count) sits after bar 3. */
	const SPLIT = `<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><rest/><duration>2</duration></note>
    </measure>
    <measure number="2">
      <note><rest/><duration>1</duration></note>
      <barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>
    </measure>
    <measure number="2a" implicit="yes">
      <note><rest/><duration>1</duration></note>
    </measure>
    <measure number="3"><note><rest/><duration>2</duration></note></measure>
    <measure number="X1" implicit="yes"><note><rest/><duration>2</duration></note></measure>
    <measure number="4"><note><rest/><duration>2</duration></note></measure>
  </part>
</score-partwise>`;

	it('mid-piece implicit bars are not counted and follow the bar they continue', () => {
		const score = new EditableScore(SPLIT);
		expect(score.insertMeasures(0, 1)).toBe(true);
		expect(numbers(score)).toEqual(['1', '2', '3', '3a', '4', 'X1', '5']);
		expect(measures(roundTrip(score))[3].getAttribute('implicit')).toBe('yes');
		expect(score.deleteMeasures(0, 1)).toBe(true);
		expect(numbers(score)).toEqual(['1', '1a', '2', 'X1', '3']);
	});

	it('the engine reads the relabelled implicit bars by their shared number', () => {
		const score = new EditableScore(SPLIT);
		expect(score.insertMeasures(0, 1)).toBe(true);
		const engine = importMusicXml(score.exportMusicXml());
		// "X1" has no number to print, so it reads by position; the rest by label.
		expect(engine.staves[0].measures.map(printedMeasureNumber)).toEqual([1, 2, 3, 3, 4, 6, 5]);
	});

	it('an implicit bar sharing a plain number keeps sharing it', () => {
		const score = new EditableScore(SPLIT.replace('number="2a"', 'number="2"'));
		expect(score.deleteMeasure(0)).toBe(true);
		expect(numbers(score)).toEqual(['1', '1', '2', 'X1', '3']);
	});

	it('inserting before a pickup makes it an ordinary bar, numbered from 1', () => {
		const score = new EditableScore(PICKUP);
		expect(score.insertMeasures(-1, 2)).toBe(true);
		const bars = measures(roundTrip(score));
		expect(bars.map((b) => b.getAttribute('number'))).toEqual(['1', '2', '3', '4', '5']);
		expect(bars.filter((b) => b.hasAttribute('implicit'))).toHaveLength(0);
		// The old pickup keeps its notes (still a short bar), now third.
		expect(bars[2].querySelector('note > pitch > step')?.textContent).toBe('G');
	});

	it('keeps a tie per voice when two voices hold the same pitch on one staff', () => {
		const score = new EditableScore(`<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><rest/><duration>2</duration><voice>1</voice></note>
    </measure>
    <measure number="2">
      <note><rest/><duration>2</duration><voice>1</voice></note>
      <backup><duration>2</duration></backup>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice><tie type="start"/></note>
    </measure>
    <measure number="3">
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><tie type="start"/></note>
      <backup><duration>2</duration></backup>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice><tie type="stop"/></note>
    </measure>
    <measure number="4">
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><tie type="stop"/></note>
    </measure>
  </part>
</score-partwise>`);
		// Bar 2 goes: voice 2's tie stop in bar 3 is left dangling. Matched by
		// pitch alone, it would close voice 1's tie start just before it and
		// survive.
		expect(score.deleteMeasure(1)).toBe(true);
		const bars = measures(roundTrip(score));
		const ties = (n: Element) => Array.from(n.querySelectorAll('tie')).map((t) => t.getAttribute('type'));
		expect(Array.from(bars[1].querySelectorAll('note')).map(ties)).toEqual([['start'], []]);
		expect(Array.from(bars[2].querySelectorAll('note')).map(ties)).toEqual([['stop']]);
	});

	it('deleting the final bars moves the closing barline onto the new last bar', () => {
		const score = new EditableScore(`<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><rest/><duration>2</duration></note>
    </measure>
    <measure number="2"><note><rest/><duration>2</duration></note></measure>
    <measure number="3">
      <note><rest/><duration>2</duration></note>
      <barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>
    </measure>
  </part>
</score-partwise>`);
		expect(score.deleteMeasures(1, 2)).toBe(true);
		const bars = measures(roundTrip(score));
		expect(bars).toHaveLength(1);
		const barline = bars[0].querySelector(':scope > barline');
		expect(barline?.getAttribute('location')).toBe('right');
		expect(barline?.querySelector('bar-style')?.textContent).toBe('light-heavy');
		expect(barline?.querySelector('repeat')?.getAttribute('direction')).toBe('backward');
		expect(childTags(bars[0]).at(-1)).toBe('barline');
	});

	it('the new last bar keeps its own right barline over the deleted one', () => {
		const score = new EditableScore(`<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions></attributes>
      <note><rest/><duration>2</duration></note>
      <barline><bar-style>light-light</bar-style></barline>
    </measure>
    <measure number="2">
      <note><rest/><duration>2</duration></note>
      <barline location="right"><bar-style>light-heavy</bar-style></barline>
    </measure>
  </part>
</score-partwise>`);
		expect(score.deleteMeasure(1)).toBe(true);
		const barlines = measures(roundTrip(score))[0].querySelectorAll('barline');
		expect(barlines).toHaveLength(1);
		expect(barlines[0].querySelector('bar-style')?.textContent).toBe('light-light');
	});

	describe('tempo across a delete', () => {
		/** Bar 2 sets a tempo (with a dynamic in its own direction), bar 3 a
		 * bare-sound tempo, bar 4 nothing, bar 5 its own tempo at its start. */
		const TEMPI = `<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <direction><direction-type><words>Andante</words></direction-type><sound tempo="80"/></direction>
      <note><rest/><duration>2</duration></note>
    </measure>
    <measure number="2">
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>100</per-minute></metronome></direction-type><sound tempo="100"/></direction>
      <direction><direction-type><dynamics><f/></dynamics></direction-type></direction>
      <note><rest/><duration>2</duration></note>
    </measure>
    <measure number="3">
      <note><rest/><duration>1</duration></note>
      <sound tempo="112"/>
      <note><rest/><duration>1</duration></note>
    </measure>
    <measure number="4"><note><rest/><duration>2</duration></note></measure>
    <measure number="5">
      <direction><direction-type><words>Lento</words></direction-type><sound tempo="60"/></direction>
      <note><rest/><duration>2</duration></note>
    </measure>
  </part>
</score-partwise>`;
		const tempi = (bar: Element) =>
			Array.from(bar.querySelectorAll(':scope > direction > sound[tempo], :scope > sound[tempo]')).map((t) =>
				t.getAttribute('tempo')
			);

		it('carries the last tempo of the deleted bars into the next bar, without the dynamics', () => {
			const score = new EditableScore(TEMPI);
			expect(score.deleteMeasures(1, 2)).toBe(true);
			const bars = measures(roundTrip(score));
			expect(tempi(bars[1])).toEqual(['112']);
			// Written as a direction, before the bar's first note.
			expect(childTags(bars[1])).toEqual(['direction', 'note']);
			expect(bars[1].querySelector('dynamics')).toBeNull();
		});

		it('keeps a metronome mark that came with the tempo', () => {
			const score = new EditableScore(TEMPI);
			expect(score.deleteMeasure(1)).toBe(true);
			const bar = measures(roundTrip(score))[1];
			expect(tempi(bar)).toEqual(['100', '112']);
			expect(bar.querySelector(':scope > direction > direction-type > metronome > per-minute')?.textContent).toBe('100');
			// The dynamic stayed with its (deleted) bar.
			expect(roundTrip(score).querySelector('dynamics')).toBeNull();
		});

		it('leaves a bar that sets its own tempo at its start alone', () => {
			const score = new EditableScore(TEMPI);
			expect(score.deleteMeasures(1, 3)).toBe(true);
			expect(tempi(measures(roundTrip(score))[1])).toEqual(['60']);
		});

		it('goes after the next bar\'s opening attributes', () => {
			// Without bar 2's own tempo, deleting bar 1 carries 80 into it.
			const score = new EditableScore(TEMPI.replace('<sound tempo="100"/>', ''));
			expect(score.deleteMeasure(0)).toBe(true);
			const first = measures(roundTrip(score))[0];
			expect(childTags(first).slice(0, 2)).toEqual(['attributes', 'direction']);
			expect(tempi(first)).toEqual(['80']);
		});
	});

	describe('spanners across a delete', () => {
		/** Five 2/4 bars, one note each. Slur 1 runs bars 1-2, slur 2 bars
		 * 1-4 (across any inner cut), a crescendo bars 2-3, an 8va bars 3-4,
		 * a pedal bars 4-5, and a first ending bars 3-4. */
		const SPANS = `<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type><notations><slur type="start" number="1"/><slur type="start" number="2"/></notations></note>
    </measure>
    <measure number="2">
      <direction><direction-type><wedge type="crescendo"/></direction-type></direction>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type><notations><slur type="stop" number="1"/></notations></note>
    </measure>
    <measure number="3">
      <barline location="left"><ending number="1" type="start">1.</ending></barline>
      <direction><direction-type><octave-shift type="down" size="8"/></direction-type></direction>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note>
      <direction><direction-type><wedge type="stop"/></direction-type><sound dynamics="90"/></direction>
    </measure>
    <measure number="4">
      <direction><direction-type><pedal type="start"/></direction-type></direction>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type><notations><slur type="stop" number="2"/></notations></note>
      <direction><direction-type><octave-shift type="stop" size="8"/></direction-type></direction>
      <barline location="right"><bar-style>light-heavy</bar-style><ending number="1" type="stop"/><repeat direction="backward"/></barline>
    </measure>
    <measure number="5">
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note>
      <direction><direction-type><pedal type="stop"/></direction-type></direction>
    </measure>
  </part>
</score-partwise>`;
		const types = (bar: Element, tag: string) =>
			Array.from(bar.querySelectorAll(tag)).map((el) => `${el.getAttribute('type')}${el.getAttribute('number') ?? ''}`);

		it('drops the surviving half of a slur and keeps one that spans the cut', () => {
			const score = new EditableScore(SPANS);
			expect(score.deleteMeasure(1)).toBe(true); // slur 1's stop bar
			const bars = measures(roundTrip(score));
			expect(types(bars[0], 'slur')).toEqual(['start2']);
			expect(types(bars[2], 'slur')).toEqual(['stop2']);
		});

		it('drops a whole slur range-deleted from under one end', () => {
			const score = new EditableScore(SPANS);
			expect(score.deleteMeasures(0, 0)).toBe(true); // both slur starts
			const bars = measures(roundTrip(score));
			expect(bars[0].querySelector('slur, notations')).toBeNull();
			expect(bars[2].querySelector('slur, notations')).toBeNull();
		});

		it('drops an orphaned hairpin, octave line and pedal, and the directions they leave empty', () => {
			const score = new EditableScore(SPANS);
			expect(score.deleteMeasures(2, 3)).toBe(true); // wedge stop, 8va, pedal start
			const bars = measures(roundTrip(score));
			expect(bars).toHaveLength(3);
			// The crescendo's direction went with it.
			expect(bars[1].querySelector('wedge, direction')).toBeNull();
			// The pedal stop's too.
			expect(bars[2].querySelector('pedal, direction')).toBeNull();
		});

		it('keeps a direction that still has a sound, with an empty words', () => {
			const score = new EditableScore(SPANS);
			expect(score.deleteMeasure(1)).toBe(true); // the crescendo's bar
			const bar = measures(roundTrip(score))[1];
			expect(bar.querySelector('wedge')).toBeNull();
			const direction = bar.querySelector(':scope > direction:has(sound)')!;
			expect(childTags(direction)).toEqual(['direction-type', 'sound']);
			expect(childTags(direction.querySelector('direction-type')!)).toEqual(['words']);
		});

		it('closes a volta on the bar before a cut that took its end', () => {
			const score = new EditableScore(SPANS);
			expect(score.deleteMeasure(3)).toBe(true);
			const bars = measures(roundTrip(score));
			expect(types(bars[2], 'ending')).toEqual(['start1', 'stop1']);
			const right = bars[2].querySelector(':scope > barline[location="right"]')!;
			expect(childTags(right)).toEqual(['ending']);
			expect(childTags(bars[2]).at(-1)).toBe('barline');
			// The 8va that started in bar 3 lost its stop, so it goes too.
			expect(bars[2].querySelector('octave-shift')).toBeNull();
		});

		it('opens a volta on the bar after a cut that took its start', () => {
			const score = new EditableScore(SPANS);
			expect(score.deleteMeasure(2)).toBe(true);
			const bars = measures(roundTrip(score));
			const left = bars[2].querySelector(':scope > barline[location="left"]')!;
			expect(left.querySelector('ending')?.textContent).toBe('1.');
			expect(types(bars[2], 'ending')).toEqual(['start1', 'stop1']);
			expect(childTags(bars[2])[0]).toBe('barline');
			// Its right barline keeps its order: ending before repeat.
			expect(childTags(bars[2].querySelector(':scope > barline[location="right"]')!)).toEqual([
				'bar-style',
				'ending',
				'repeat'
			]);
		});

		it('a volta end moved with the closing barline stays paired', () => {
			const score = new EditableScore(SPANS);
			expect(score.deleteMeasure(4)).toBe(true);
			expect(score.deleteMeasure(3)).toBe(true); // the last bar: its barline moves back
			const bars = measures(roundTrip(score));
			expect(types(bars[2], 'ending')).toEqual(['start1', 'stop1']);
			expect(bars[2].querySelectorAll(':scope > barline[location="right"]')).toHaveLength(1);
			expect(bars[2].querySelector('repeat')).not.toBeNull();
		});

		it('every cut leaves a score the engine imports, bar for bar', () => {
			for (const [start, end] of [
				[0, 0],
				[1, 1],
				[2, 2],
				[3, 3],
				[4, 4],
				[1, 2],
				[2, 3]
			]) {
				const score = new EditableScore(SPANS);
				expect(score.deleteMeasures(start, end)).toBe(true);
				const engine = importMusicXml(score.exportMusicXml());
				expect(engine.staves[0].measures).toHaveLength(5 - (end - start + 1));
			}
		});

		it('pairs slurs per voice and leaves spanners it did not break alone', () => {
			const score = new EditableScore(`<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice><notations><slur type="start"/></notations></note>
      <backup><duration>2</duration></backup>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice><notations><slur type="start"/></notations></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice><notations><slur type="stop"/></notations></note>
      <backup><duration>2</duration></backup>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice></note>
    </measure>
    <measure number="3">
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice><notations><slur type="stop" number="3"/></notations></note>
      <backup><duration>2</duration></backup>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice><notations><slur type="stop"/></notations></note>
    </measure>
  </part>
</score-partwise>`);
			expect(score.deleteMeasure(1)).toBe(true);
			const bars = measures(roundTrip(score));
			// Voice 1's slur lost its stop; voice 2's runs across the cut.
			expect(Array.from(bars[0].querySelectorAll('note')).map((n) => types(n, 'slur'))).toEqual([[], ['start']]);
			// The stray number-3 stop was dangling before the delete: kept.
			expect(Array.from(bars[1].querySelectorAll('note')).map((n) => types(n, 'slur'))).toEqual([['stop3'], ['stop']]);
		});
	});

	it('pageBreaks lists the bars that start a page, and follows a delete', () => {
		const score = new EditableScore(FOUR_BARS);
		expect(score.pageBreaks()).toEqual([2]); // bar 0's new-page is page 1 itself
		expect(score.deleteMeasure(1)).toBe(true);
		expect(score.pageBreaks()).toEqual([1]);
		expect(score.deleteMeasure(1)).toBe(true); // the break bar: it moves on
		expect(score.pageBreaks()).toEqual([1]);
	});

	it('undo restores a bar delete exactly', () => {
		const score = new EditableScore(FOUR_BARS);
		const history = new EditHistory();
		const before = score.serialize();
		history.record(before);
		expect(score.deleteMeasures(0, 1)).toBe(true);
		const restored = new EditableScore(history.undo(score.serialize())!);
		expect(restored.serialize()).toBe(before);
	});
});

// The note-level edits the review page's toolbar drives: transpose, note to
// rest and duration.

describe('EditableScore.transpose', () => {
	it('moves up by a semitone, spelling with a sharp and drawing it', () => {
		const score = new EditableScore(ONE_PART);
		score.transpose(0, 1); // C4 -> C#4
		expect(score.get(0)!.pitch).toEqual({ step: 'C', alter: 1, octave: 4 });
		const note = roundTrip(score).querySelectorAll('note')[0];
		expect(childTags(note.querySelector('pitch')!)).toEqual(['step', 'alter', 'octave']);
		expect(note.querySelector('accidental')!.textContent).toBe('sharp');
	});

	it('moves down with a flat spelling, and back to natural drops the accidental', () => {
		const score = new EditableScore(ONE_PART);
		score.transpose(1, -1); // D4 -> Db4
		expect(score.get(1)!.pitch).toEqual({ step: 'D', alter: -1, octave: 4 });
		score.transpose(1, 1); // Db4 -> D4
		expect(score.get(1)!.pitch).toEqual({ step: 'D', alter: 0, octave: 4 });
		const note = roundTrip(score).querySelectorAll('note')[1];
		expect(note.querySelector('pitch > alter')).toBeNull();
		expect(note.querySelector('accidental')).toBeNull();
	});

	it('crosses the octave boundary and moves a whole octave', () => {
		const score = new EditableScore(ONE_PART);
		score.transpose(6, 1); // B4 -> C5
		expect(score.get(6)!.pitch).toEqual({ step: 'C', alter: 0, octave: 5 });
		score.transpose(6, -12); // C5 -> C4
		expect(score.get(6)!.pitch).toEqual({ step: 'C', alter: 0, octave: 4 });
	});

	it('leaves a rest alone', () => {
		const score = new EditableScore(ONE_PART);
		const before = score.serialize();
		score.transpose(7, 1);
		expect(score.serialize()).toBe(before);
	});
});

describe('EditableScore.deleteToRest', () => {
	it('turns a note into a rest of the same duration, keeping onsets', () => {
		const score = new EditableScore(ONE_PART);
		const onsets = score.list().map((n) => n.onsetWholeNotes);
		score.deleteToRest(2);
		expect(score.get(2)!.isRest).toBe(true);
		expect(score.get(2)!.pitch).toBeNull();
		expect(score.list().map((n) => n.onsetWholeNotes)).toEqual(onsets);
		const note = roundTrip(score).querySelectorAll('note')[2];
		expect(childTags(note)).toEqual(['rest', 'duration', 'type']);
	});

	it("promotes the next chord member when the chord's anchor goes", () => {
		const chord = ONE_PART.replace(
			'<note><pitch><step>D</step><octave>4</octave></pitch>',
			'<note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>' +
				'<note><pitch><step>D</step><octave>4</octave></pitch>'
		);
		// Note 0 is C4, note 1 the E4 stacked on it.
		const score = new EditableScore(chord);
		expect(score.get(1)!.isChord).toBe(true);
		score.deleteToRest(0);
		expect(score.get(0)!.isRest).toBe(true);
		expect(score.get(1)!.isChord).toBe(false);
		expect(score.get(1)!.pitch).toEqual({ step: 'E', alter: 0, octave: 4 });
	});
});

/** Divisions 2, so an eighth is representable: a half note then a half
 * rest in a 4/4 bar. */
const HALF_THEN_REST = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Music</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>half</type></note>
      <note><rest/><duration>4</duration><voice>1</voice><type>half</type></note>
    </measure>
  </part>
</score-partwise>`;

describe('EditableScore.setDuration', () => {
	it('lengthening eats into the following rest', () => {
		const score = new EditableScore(HALF_THEN_REST);
		expect(score.setDuration(0, { type: 'half', dots: 1 })).toBe(true);
		const notes = roundTrip(score).querySelectorAll('note');
		expect(notes[0].querySelector('duration')!.textContent).toBe('6');
		expect(notes[0].querySelectorAll('dot')).toHaveLength(1);
		expect(notes[1].querySelector('duration')!.textContent).toBe('2');
		expect(score.noteDuration(0)).toEqual({ type: 'half', dots: 1 });
	});

	it('a whole note consumes the rest entirely', () => {
		const score = new EditableScore(HALF_THEN_REST);
		expect(score.setDuration(0, { type: 'whole', dots: 0 })).toBe(true);
		expect(score.list()).toHaveLength(1);
	});

	it('shortening hands the freed time to the following rest', () => {
		const score = new EditableScore(HALF_THEN_REST);
		expect(score.setDuration(0, { type: 'eighth', dots: 0 })).toBe(true);
		const notes = roundTrip(score).querySelectorAll('note');
		expect(notes[0].querySelector('duration')!.textContent).toBe('1');
		expect(notes[1].querySelector('duration')!.textContent).toBe('7');
	});

	it('refuses an unrepresentable value, a no-op and an overfill', () => {
		const score = new EditableScore(HALF_THEN_REST);
		const before = score.serialize();
		expect(score.setDuration(0, { type: '16th', dots: 1 })).toBe(false); // 0.75 divisions
		expect(score.setDuration(0, { type: 'half', dots: 0 })).toBe(false); // no-op
		expect(score.serialize()).toBe(before);
		// ONE_PART's C4 is followed by a pitched D4: no rest to absorb a half.
		expect(new EditableScore(ONE_PART).setDuration(0, { type: 'half', dots: 0 })).toBe(false);
	});
});

/** Tenor + Bass, 4 bars each, key of 1 flat at m0. The tenor reads in bass
 * clef (the usual scan misread), with a stray mid-bar treble clef in m0 and a
 * restated bass clef at m2; both parts have a key change to 0 at m3. Note
 * indices: the tenor's m0 holds 0 and 1, then one note a bar (2, 3, 4); the
 * bass part's are 5..8. */
const TENOR_BASS = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Tenor</part-name></score-part>
    <score-part id="P2"><part-name>Bass</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>-1</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>B</step><alter>-1</alter><octave>3</octave></pitch><duration>2</duration><type>half</type></note>
      <attributes><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
    </measure>
    <measure number="2"><note><pitch><step>F</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note></measure>
    <measure number="3">
      <attributes><clef><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>A</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="4">
      <attributes><key><fifths>0</fifths></key></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>-1</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2"><note><pitch><step>B</step><alter>-1</alter><octave>2</octave></pitch><duration>4</duration><type>whole</type></note></measure>
    <measure number="3"><note><pitch><step>F</step><octave>2</octave></pitch><duration>4</duration><type>whole</type></note></measure>
    <measure number="4">
      <attributes><key><fifths>0</fifths></key></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

const TREBLE_8VB = { sign: 'G', line: 2, octaveChange: -1 };
const pitches = (score: EditableScore) => score.list().map((n) => n.pitch);

describe('review page clef tool: treble 8vb, ranges and the whole part', () => {
	it('reads treble 8vb back with its octave change, and tells it apart from treble', () => {
		const score = new EditableScore(TENOR_BASS);
		expect(score.setClefRange('P1', 1, 1, 1, TREBLE_8VB)).toBe(true);
		expect(score.clefAtMeasure('P1', 1, 1)).toEqual(TREBLE_8VB);
		const clef = measures(roundTrip(score))[1].querySelector(':scope > attributes > clef')!;
		expect(childTags(clef)).toEqual(['sign', 'line', 'clef-octave-change']);
		expect(clef.querySelector('clef-octave-change')!.textContent).toBe('-1');

		expect(sameClef(TREBLE_8VB, { sign: 'G', line: 2 })).toBe(false);
		expect(sameClef({ sign: 'G', line: 2, octaveChange: 0 }, { sign: 'G', line: 2 })).toBe(true);
		// Treble over 8vb is a real change, and drops the octave change.
		expect(score.setClefRange('P1', 1, 1, 1, { sign: 'G', line: 2 })).toBe(true);
		expect(score.clefAtMeasure('P1', 1, 1)).toEqual({ sign: 'G', line: 2 });
		expect(
			measures(roundTrip(score))[1].querySelector(':scope > attributes > clef > clef-octave-change')
		).toBeNull();
	});

	it('keeps every sounding pitch: notes move on the staff, they do not change', () => {
		const score = new EditableScore(TENOR_BASS);
		const before = pitches(score);
		expect(score.setClefRange('P1', 1, 1, 2, TREBLE_8VB)).toBe(true);
		expect(score.setClefRange('P1', 1, 0, 3, { sign: 'C', line: 3 })).toBe(true);
		expect(pitches(score)).toEqual(before);
	});

	it('the whole part: one clef at the start, every other clef change of that staff gone', () => {
		const score = new EditableScore(TENOR_BASS);
		const last = score.measureCount() - 1;
		expect(score.setClefRange('P1', 1, 0, last, TREBLE_8VB)).toBe(true);

		const doc = roundTrip(score);
		expect(doc.querySelectorAll('part[id="P1"] clef').length).toBe(1); // the mid-bar G and m2's F are gone
		for (let i = 0; i <= last; i++) expect(score.clefAtMeasure('P1', 1, i)).toEqual(TREBLE_8VB);
		// The emptied mid-bar <attributes> goes too; the key change at m3 stays.
		expect(measures(doc)[0].querySelectorAll(':scope > attributes').length).toBe(1);
		expect(measures(doc)[3].querySelector(':scope > attributes > key > fifths')!.textContent).toBe('0');
		// The other part is untouched.
		expect(score.clefAtMeasure('P2', 1, 2)).toEqual({ sign: 'F', line: 4 });
		// And it is a no-op the second time.
		expect(score.setClefRange('P1', 1, 0, last, TREBLE_8VB)).toBe(false);
	});

	it('clefRunEnd: the bars that show the clef, up to the next real change', () => {
		const score = new EditableScore(TENOR_BASS);
		// m1 reads treble (the mid-bar change in m0 carries on); m2 restates bass.
		expect(score.clefRunEnd('P1', 1, 1)).toBe(1);
		expect(score.clefRunEnd('P1', 1, 2)).toBe(3);
		expect(score.clefRunEnd('P2', 1, 0)).toBe(3);
		// A restated same clef does not end the run.
		score.setClefRange('P2', 1, 2, 2, { sign: 'F', line: 4 });
		expect(score.clefRunEnd('P2', 1, 0)).toBe(3);
		expect(score.clefRunEnd('P9', 1, 0)).toBe(0);
	});
});

describe('review page key tool: from a bar onward, every part', () => {
	it('writes the key in every part at that bar, stops at the next key change, keeps pitches', () => {
		const score = new EditableScore(TENOR_BASS);
		const before = pitches(score);
		// Note 2 is the tenor's second bar (measure index 1).
		expect(score.setKey(2, -2)).toBe(true);

		expect(pitches(score)).toEqual(before);
		const bass = score.list().find((n) => n.partId === 'P2' && n.measureIndex === 1)!;
		expect(score.keyAt(bass.index)).toBe(-2); // the other part too
		const tenorBar3 = score.list().find((n) => n.partId === 'P1' && n.measureIndex === 2)!;
		expect(score.keyAt(tenorBar3.index)).toBe(-2);
		const tenorBar4 = score.list().find((n) => n.partId === 'P1' && n.measureIndex === 3)!;
		expect(score.keyAt(tenorBar4.index)).toBe(0); // the later key change stays
		expect(score.keyAt(0)).toBe(-1); // bars before are untouched
	});

	it('nextKeyChange: the bar the key stops applying at, or null', () => {
		const score = new EditableScore(TENOR_BASS);
		expect(score.nextKeyChange(0)).toBe(3);
		expect(score.nextKeyChange(3)).toBeNull();
		score.setKey(2, 2);
		expect(score.nextKeyChange(0)).toBe(1);
		expect(score.nextKeyChange(1)).toBe(3);
	});
});
