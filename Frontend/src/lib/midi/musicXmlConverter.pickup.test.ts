// jsdom for `DOMParser`, which `parseMusicXmlFile` needs.
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseMusicXmlFile } from '../musicxml/parser.ts';
import type { MixPart, ParsedMIDI, VisualState } from './types.ts';
import { convert, convertVisualParts } from './musicXmlConverter.ts';

function pitch(step: string, octave: number): string {
	return `<pitch><step>${step}</step><octave>${octave}</octave></pitch>`;
}

/** A soprano line in 2/4 at quarter = 500ms, `divisions` = 2 (a duration
 * is a count of eighths), opening with an eighth-note pickup the way
 * "Ezekiel Saw de Wheel" does:
 * - m0 (pickup): G4 eighth, tied into m1, so the merged note crosses the
 *   pickup's barline.
 * - m1: the tied G4 quarter, then D5 tied across the m1/m2 barline.
 * - m2: D5 eighth, E5 dotted quarter.
 * - m3: the closing bar that completes the pickup, F5 dotted quarter, so
 *   the converter has to pad it back to a full bar. */
function pickupScore(withPickup: boolean): string {
	const pickup = withPickup
		? `<measure number="0" implicit="yes">
      <attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <direction><sound tempo="120"/></direction>
      <note>${pitch('G', 4)}<duration>1</duration><tie type="start"/><lyric><text>Ez</text></lyric></note>
    </measure>`
		: '';
	const firstBarAttributes = withPickup
		? ''
		: `<attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <direction><sound tempo="120"/></direction>`;
	return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>
  <part id="P1">
    ${pickup}
    <measure number="1">
      ${firstBarAttributes}
      <note>${pitch('G', 4)}<duration>2</duration>${withPickup ? '<tie type="stop"/>' : ''}</note>
      <note>${pitch('D', 5)}<duration>2</duration><tie type="start"/></note>
    </measure>
    <measure number="2">
      <note>${pitch('D', 5)}<duration>1</duration><tie type="stop"/></note>
      <note>${pitch('E', 5)}<duration>3</duration></note>
    </measure>
    <measure number="3">
      <note>${pitch('F', 5)}<duration>3</duration></note>
    </measure>
  </part>
</score-partwise>`;
}

const UNITS_PER_MEASURE = 8; // 2/4 on the converter's 16th-note grid
const PICKUP_UNITS = 2; // one eighth

interface WrittenMeasure {
	number: string | null;
	implicit: string | null;
	backups: number[];
	notes: { voice: string | null; pitch: string | null; duration: number; tie: string[]; lyric: string | null }[];
}

function partMeasures(xml: string, partId: string): WrittenMeasure[] {
	const doc = new DOMParser().parseFromString(xml, 'application/xml');
	const part = doc.querySelector(`part[id="${partId}"]`)!;
	return [...part.querySelectorAll('measure')].map((measure) => ({
		number: measure.getAttribute('number'),
		implicit: measure.getAttribute('implicit'),
		backups: [...measure.querySelectorAll('backup duration')].map((d) => Number(d.textContent)),
		notes: [...measure.querySelectorAll('note')].map((note) => {
			const step = note.querySelector('step')?.textContent;
			return {
				voice: note.querySelector('voice')?.textContent ?? null,
				pitch: step ? `${step}${note.querySelector('octave')!.textContent}` : null,
				duration: Number(note.querySelector('duration')!.textContent),
				tie: [...note.querySelectorAll('tie')].map((t) => t.getAttribute('type')!),
				lyric: note.querySelector('lyric text')?.textContent ?? null
			};
		})
	}));
}

const plain = (m: WrittenMeasure) => m.notes.map((n) => [n.pitch, n.duration, n.tie]);
const total = (m: WrittenMeasure) => m.notes.reduce((sum, n) => sum + n.duration, 0);

function activeStates(parsed: ParsedMIDI): Record<MixPart, VisualState> {
	return Object.fromEntries(parsed.parts.map((p) => [p.id, 'active' as VisualState])) as Record<MixPart, VisualState>;
}

describe('convert with a pickup', () => {
	const parsed = parseMusicXmlFile(pickupScore(true));
	const measures = partMeasures(convert(parsed, 'soprano').xml, 'P1');

	it('reads the pickup length off the score', () => {
		expect(parsed.pickupMs).toBe(250);
	});

	it('writes the pickup as an implicit measure 0, then numbers full bars from 1', () => {
		expect(measures.map((m) => [m.number, m.implicit])).toEqual([
			['0', 'yes'],
			['1', null],
			['2', null],
			['3', null]
		]);
	});

	it('puts the first barline after the pickup and every later one a full bar on', () => {
		expect(measures.map(total)).toEqual([PICKUP_UNITS, UNITS_PER_MEASURE, UNITS_PER_MEASURE, UNITS_PER_MEASURE]);
	});

	it('ties a note across the pickup barline and the next one', () => {
		expect(plain(measures[0])).toEqual([['G4', 2, ['start']]]);
		expect(measures[0].notes[0].lyric).toBe('Ez');
		expect(plain(measures[1])).toEqual([
			['G4', 4, ['stop']],
			['D5', 4, ['start']]
		]);
		expect(plain(measures[2])).toEqual([
			['D5', 2, ['stop']],
			['E5', 6, []]
		]);
	});

	it('pads the closing partial bar out to a full one', () => {
		expect(plain(measures[3])).toEqual([
			['F5', 6, []],
			[null, 2, []]
		]);
	});
});

describe('convert without a pickup', () => {
	const parsed = parseMusicXmlFile(pickupScore(false));
	const measures = partMeasures(convert(parsed, 'soprano').xml, 'P1');

	it('leaves pickupMs off and numbers measures from 1 as before', () => {
		expect('pickupMs' in parsed).toBe(false);
		expect(measures.map((m) => [m.number, m.implicit])).toEqual([
			['1', null],
			['2', null],
			['3', null]
		]);
		expect(measures.map(total)).toEqual([UNITS_PER_MEASURE, UNITS_PER_MEASURE, UNITS_PER_MEASURE]);
	});
});

describe('convertVisualParts with a pickup', () => {
	const parsed = parseMusicXmlFile(pickupScore(true));
	const xml = convertVisualParts(parsed, activeStates(parsed)).xml;

	it('pads a part with no notes with a pickup-length rest, then full-bar rests', () => {
		// P2 is the alto, which this file never writes a note for.
		const alto = partMeasures(xml, 'P2');
		expect(alto.map((m) => [m.number, m.implicit])).toEqual([
			['0', 'yes'],
			['1', null],
			['2', null],
			['3', null]
		]);
		expect(alto.map(plain)).toEqual([
			[[null, PICKUP_UNITS, []]],
			[[null, UNITS_PER_MEASURE, []]],
			[[null, UNITS_PER_MEASURE, []]],
			[[null, UNITS_PER_MEASURE, []]]
		]);
	});

	it('lines the soprano barlines up with the padded parts', () => {
		expect(partMeasures(xml, 'P1').map(total)).toEqual([
			PICKUP_UNITS,
			UNITS_PER_MEASURE,
			UNITS_PER_MEASURE,
			UNITS_PER_MEASURE
		]);
	});
});

/** A soprano `splitChordalDivisi` auto-split, built directly so desk 2 can
 * be silent for the whole piece: desk 1 sings the pickup and two bars, desk
 * 2 has no notes at all, so `deskMeasuresFor` has to pad desk 2 from
 * measure 0 on. 2/4 at quarter = 500ms with an eighth pickup (250ms). */
function deskPickupPiece(): ParsedMIDI {
	return {
		notes: [
			{ pitch: 67, startMs: 0, durationMs: 250, partId: 'soprano-1' },
			{ pitch: 72, startMs: 250, durationMs: 500, partId: 'soprano-1' },
			{ pitch: 74, startMs: 750, durationMs: 500, partId: 'soprano-1' },
			{ pitch: 76, startMs: 1250, durationMs: 750, partId: 'soprano-1' }
		],
		backingNotes: [],
		lyrics: [],
		tempoBPM: 120,
		timeSignature: { numerator: 2, denominator: 4 },
		pickupMs: 250,
		keySignatureFifths: 0,
		parts: [
			{ id: 'soprano-1', base: 'soprano', subIndex: 1, label: 'Soprano 1', autoSplit: true },
			{ id: 'soprano-2', base: 'soprano', subIndex: 2, label: 'Soprano 2', autoSplit: true },
			{ id: 'accompaniment', base: 'accompaniment', label: 'Accompaniment' }
		],
		trackParts: {},
		voicePartChannels: {},
		ambiguousParts: []
	};
}

describe('convertVisualParts on a merged divisi staff with a pickup', () => {
	const parsed = deskPickupPiece();
	const measures = partMeasures(convertVisualParts(parsed, activeStates(parsed)).xml, 'P1');
	const voice = (m: WrittenMeasure, v: string) =>
		m.notes.filter((n) => n.voice === v).map((n) => [n.pitch, n.duration, n.tie]);

	it('numbers the pickup 0 and writes each desk as its own voice', () => {
		expect(measures.map((m) => [m.number, m.implicit])).toEqual([
			['0', 'yes'],
			['1', null],
			['2', null]
		]);
	});

	it('pads the silent desk with a pickup-length rest first, then full-bar rests', () => {
		expect(measures[0].backups).toEqual([PICKUP_UNITS]);
		expect(voice(measures[0], '1')).toEqual([['G4', 2, []]]);
		expect(voice(measures[0], '2')).toEqual([[null, PICKUP_UNITS, []]]);
		for (const m of measures.slice(1)) {
			expect(m.backups).toEqual([UNITS_PER_MEASURE]);
			expect(voice(m, '2')).toEqual([[null, UNITS_PER_MEASURE, []]]);
		}
	});

	it('keeps desk 1 on the shifted barlines', () => {
		expect(voice(measures[1], '1')).toEqual([
			['C5', 4, []],
			['D5', 4, []]
		]);
		expect(voice(measures[2], '1')).toEqual([
			['E5', 6, []],
			[null, 2, []]
		]);
	});
});
