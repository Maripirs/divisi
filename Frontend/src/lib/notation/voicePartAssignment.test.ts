import { describe, expect, it } from 'vitest';
import type { MIDILyricEvent, MIDINote, MixPart, VisualState, VoicePartInfo } from '../midi/types.ts';
import { assignVoiceParts, mergeSplitDesksForDisplay, splitChordalDivisi } from './voicePartAssignment.ts';

// Base parts list shape every test starts from: plain SATB + accompaniment,
// the same unsplit shape `assignVoiceParts` produces for a file that names
// no split at all.
const flatParts: VoicePartInfo[] = [
	{ id: 'soprano', base: 'soprano', label: 'Soprano' },
	{ id: 'alto', base: 'alto', label: 'Alto' },
	{ id: 'tenor', base: 'tenor', label: 'Tenor' },
	{ id: 'bass', base: 'bass', label: 'Bass' },
	{ id: 'accompaniment', base: 'accompaniment', label: 'Accompaniment' }
];

function note(pitch: number, startMs: number, partId: string, durationMs = 500): MIDINote {
	return { pitch, startMs, durationMs, partId };
}

describe('assignVoiceParts ambiguous candidates', () => {
	it('surfaces every unnamed candidate as ambiguous when a 5-part divisi split breaks the exact-count fallback', () => {
		// The real bug this feature exists to prevent: 5 unnamed vocal parts
		// (a divisi split, e.g. Soprano 1/2 + Alto + Tenor + Bass) with no
		// names to match on pass 1, and pass 2's mean-pitch fallback only
		// fires when the unmatched-candidate count exactly equals the
		// remaining-SATB-slot count (4) -- 5 != 4, so historically every one
		// of these silently fell through to Accompaniment with no trace.
		const tracks = [
			{ name: null, pitches: [72, 74] }, // soprano 1 range
			{ name: null, pitches: [67, 69] }, // soprano 2 range
			{ name: null, pitches: [60, 62] }, // alto range
			{ name: null, pitches: [53, 55] }, // tenor range
			{ name: null, pitches: [45, 47] } // bass range
		];
		const result = assignVoiceParts(tracks);

		expect(result.trackParts).toEqual({});
		expect(result.ambiguous).toHaveLength(5);
		expect(result.ambiguous.map((a) => a.index)).toEqual([0, 1, 2, 3, 4]);
		expect(result.ambiguous[0]).toEqual({ index: 0, name: null, minPitch: 72, maxPitch: 74, meanPitch: 73 });
	});

	it('excludes a track that was actually assigned, whether by name match or the mean-pitch fallback', () => {
		const tracks = [
			{ name: 'Soprano', pitches: [72] },
			{ name: null, pitches: [60] }, // fills alto via the exact-count fallback
			{ name: null, pitches: [53] }, // fills tenor via the exact-count fallback
			{ name: null, pitches: [45] } // fills bass via the exact-count fallback
		];
		const result = assignVoiceParts(tracks);

		expect(result.trackParts).toEqual({ 0: 'soprano', 1: 'alto', 2: 'tenor', 3: 'bass' });
		expect(result.ambiguous).toEqual([]);
	});

	it('excludes a candidate with no notes at all (the multi-staff/instrumental exclusion callers rely on)', () => {
		const tracks = [{ name: null, pitches: [] }];
		const result = assignVoiceParts(tracks);

		expect(result.ambiguous).toEqual([]);
	});
});

describe('assignVoiceParts desk numbering', () => {
	const ids = (names: (string | null)[], pitches: number[][]) =>
		assignVoiceParts(names.map((name, i) => ({ name, pitches: pitches[i] }))).trackParts;

	it('gives an unnumbered part the lowest free desk, even when it sings lower (Ezekiel "Tenor" + "Tenor 2")', () => {
		expect(ids(['Tenor', 'Tenor 2'], [[50], [57]])).toMatchObject({ 0: 'tenor-1', 1: 'tenor-2' });
	});

	it('fills free numbers in file order around the explicit ones', () => {
		expect(ids(['Alto', 'Alto 1', 'Alto'], [[60], [62], [64]])).toEqual({ 0: 'alto-2', 1: 'alto-1', 2: 'alto-3' });
	});

	it('trusts complete, collision-free numbering as written', () => {
		expect(ids(['Soprano 2', 'Soprano 1'], [[74], [67]])).toMatchObject({ 0: 'soprano-2', 1: 'soprano-1' });
	});

	it('falls back to high->low mean pitch when explicit numbers collide', () => {
		expect(ids(['Bass 1', 'Bass 1'], [[40], [50]])).toMatchObject({ 0: 'bass-2', 1: 'bass-1' });
	});

	it('falls back to high->low mean pitch when no track is numbered', () => {
		expect(ids(['Tenor', 'Tenor'], [[50], [57]])).toMatchObject({ 0: 'tenor-2', 1: 'tenor-1' });
	});
});

describe('splitChordalDivisi', () => {
	it('splits a base voice whose every onset has exactly 2 notes, higher pitch on desk 1', () => {
		const notes: MIDINote[] = [
			note(67, 0, 'soprano'), // G4
			note(60, 0, 'soprano'), // C4
			note(69, 500, 'soprano'), // A4
			note(62, 500, 'soprano') // D4
		];
		const result = splitChordalDivisi(flatParts, notes, []);

		expect(result.parts.map((p) => p.id)).toEqual([
			'soprano-1',
			'soprano-2',
			'alto',
			'tenor',
			'bass',
			'accompaniment'
		]);
		const soprano1 = result.parts.find((p) => p.id === 'soprano-1')!;
		const soprano2 = result.parts.find((p) => p.id === 'soprano-2')!;
		expect(soprano1).toEqual({ id: 'soprano-1', base: 'soprano', subIndex: 1, label: 'Soprano 1', autoSplit: true });
		expect(soprano2).toEqual({ id: 'soprano-2', base: 'soprano', subIndex: 2, label: 'Soprano 2', autoSplit: true });

		const desk1Notes = result.notes.filter((n) => n.partId === 'soprano-1').map((n) => n.pitch);
		const desk2Notes = result.notes.filter((n) => n.partId === 'soprano-2').map((n) => n.pitch);
		expect(desk1Notes).toEqual([67, 69]);
		expect(desk2Notes).toEqual([60, 62]);
		expect(result.notes.some((n) => n.partId === 'soprano')).toBe(false);
	});

	it('duplicates a 1-note onset onto both desks while still splitting 2-note onsets by pitch rank', () => {
		const notes: MIDINote[] = [
			note(67, 0, 'alto'), // 2-note onset: G4/C4
			note(60, 0, 'alto'),
			note(64, 500, 'alto') // 1-note onset (unison moment): E4
		];
		const result = splitChordalDivisi(flatParts, notes, []);

		const desk1 = result.notes.filter((n) => n.partId === 'alto-1');
		const desk2 = result.notes.filter((n) => n.partId === 'alto-2');
		expect(desk1.map((n) => n.pitch)).toEqual([67, 64]);
		expect(desk2.map((n) => n.pitch)).toEqual([60, 64]);
		// Both desks carry the unison note at the same pitch/timing.
		expect(desk1.find((n) => n.startMs === 500)?.pitch).toBe(desk2.find((n) => n.startMs === 500)?.pitch);
	});

	it('leaves a monophonic base voice unsplit', () => {
		const notes: MIDINote[] = [note(60, 0, 'tenor'), note(62, 500, 'tenor'), note(64, 1000, 'tenor')];
		const result = splitChordalDivisi(flatParts, notes, []);

		expect(result.parts).toEqual(flatParts);
		expect(result.notes).toEqual(notes);
	});

	it('bails out entirely when any onset stacks more than 2 notes, even with clean 2-note onsets elsewhere', () => {
		const notes: MIDINote[] = [
			note(67, 0, 'bass'),
			note(60, 0, 'bass'),
			note(72, 500, 'bass'),
			note(65, 500, 'bass'),
			note(58, 500, 'bass') // 3-note onset
		];
		const result = splitChordalDivisi(flatParts, notes, []);

		expect(result.parts).toEqual(flatParts);
		expect(result.notes).toEqual(notes);
		expect(result.notes.some((n) => n.partId === 'bass-1')).toBe(false);
	});

	it('duplicates a lyric at a split onset onto both desk ids', () => {
		const notes: MIDINote[] = [note(67, 0, 'soprano'), note(60, 0, 'soprano')];
		const lyrics: MIDILyricEvent[] = [{ text: 'Glo-', timeMs: 0, partId: 'soprano' }];
		const result = splitChordalDivisi(flatParts, notes, lyrics);

		expect(result.lyrics).toEqual([
			{ text: 'Glo-', timeMs: 0, partId: 'soprano-1' },
			{ text: 'Glo-', timeMs: 0, partId: 'soprano-2' }
		]);
	});

	it('is a no-op for a base voice already absent from parts (already name-split)', () => {
		const alreadySplitParts: VoicePartInfo[] = [
			{ id: 'soprano-1', base: 'soprano', subIndex: 1, label: 'Soprano 1' },
			{ id: 'soprano-2', base: 'soprano', subIndex: 2, label: 'Soprano 2' },
			{ id: 'alto', base: 'alto', label: 'Alto' },
			{ id: 'tenor', base: 'tenor', label: 'Tenor' },
			{ id: 'bass', base: 'bass', label: 'Bass' },
			{ id: 'accompaniment', base: 'accompaniment', label: 'Accompaniment' }
		];
		const notes: MIDINote[] = [note(67, 0, 'soprano-1'), note(60, 0, 'soprano-2')];
		const result = splitChordalDivisi(alreadySplitParts, notes, []);

		expect(result.parts).toEqual(alreadySplitParts);
		expect(result.notes).toEqual(notes);
	});

	describe('voice rule (notes carrying MusicXML voice + measure)', () => {
		// 1000ms measures. Mirrors the shape of "The Challenge of Thor"'s
		// closing soprano divisi: two `<voice>`s on one staff moving in
		// different rhythms, voice "21" the higher line.
		function vnote(
			pitch: number,
			startMs: number,
			sourceVoice: string,
			measureIndex: number,
			durationMs = 500,
			endMeasureIndex = measureIndex
		): MIDINote {
			return { pitch, startMs, durationMs, partId: 'soprano', sourceVoice, measureIndex, endMeasureIndex };
		}
		const desk = (notes: MIDINote[], id: string) =>
			notes.filter((n) => n.partId === id).map((n) => [n.startMs, n.pitch]);

		it('splits two voices with different rhythms by voice, with no cross-cloning', () => {
			const notes: MIDINote[] = [
				vnote(77, 0, '21', 0, 750), // F5, a dotted half...
				vnote(76, 750, '21', 0, 250), // ...then E5
				vnote(67, 0, '22', 0, 250), // G4 in quarters underneath
				vnote(69, 250, '22', 0, 250),
				vnote(71, 500, '22', 0, 250),
				vnote(72, 750, '22', 0, 250)
			];
			const result = splitChordalDivisi(flatParts, notes, []);

			expect(result.parts.map((p) => p.id).slice(0, 2)).toEqual(['soprano-1', 'soprano-2']);
			expect(desk(result.notes, 'soprano-1')).toEqual([
				[0, 77],
				[750, 76]
			]);
			expect(desk(result.notes, 'soprano-2')).toEqual([
				[0, 67],
				[250, 69],
				[500, 71],
				[750, 72]
			]);
		});

		it('leaves a desk silent while its voice rests, including through a tie-held note in the other voice', () => {
			const notes: MIDINote[] = [
				// m0: voice 21 rests for the first half; voice 22 sings throughout.
				vnote(77, 0, '22', 0, 500), // F5 on desk 2 only
				vnote(79, 500, '21', 0, 500),
				vnote(72, 500, '22', 0, 1500, 1), // C5 tied into m1
				// m1: only voice 21 *starts* a note, but 22 is still holding its tie.
				vnote(81, 1000, '21', 1, 1000)
			];
			const result = splitChordalDivisi(flatParts, notes, []);

			expect(desk(result.notes, 'soprano-1')).toEqual([
				[500, 79],
				[1000, 81]
			]);
			expect(desk(result.notes, 'soprano-2')).toEqual([
				[0, 77],
				[500, 72]
			]);
		});

		it('ranks the voices by mean pitch over the run, not by voice number', () => {
			const notes: MIDINote[] = [vnote(60, 0, '1', 0), vnote(72, 0, '2', 0), vnote(74, 500, '2', 0)];
			const result = splitChordalDivisi(flatParts, notes, []);

			expect(desk(result.notes, 'soprano-1')).toEqual([
				[0, 72],
				[500, 74]
			]);
			expect(desk(result.notes, 'soprano-2')).toEqual([[0, 60]]);
		});

		it('keeps the onset rule (hi/lo chord split, unison cloned) for single-voice measures of the same part', () => {
			const notes: MIDINote[] = [
				// m0: one voice, a 2-note chord then a single note.
				vnote(72, 0, '1', 0),
				vnote(65, 0, '1', 0),
				vnote(69, 500, '1', 0),
				// m1: two voices.
				vnote(74, 1000, '1', 1, 1000),
				vnote(62, 1000, '2', 1, 500),
				vnote(64, 1500, '2', 1, 500)
			];
			const result = splitChordalDivisi(flatParts, notes, []);

			expect(desk(result.notes, 'soprano-1')).toEqual([
				[0, 72],
				[500, 69],
				[1000, 74]
			]);
			expect(desk(result.notes, 'soprano-2')).toEqual([
				[0, 65],
				[500, 69],
				[1000, 62],
				[1500, 64]
			]);
		});

		it('splits a part with 2-voice measures even when it has no 2-note chord anywhere', () => {
			const notes: MIDINote[] = [vnote(67, 0, '1', 0, 1000), vnote(72, 1000, '1', 1), vnote(64, 1500, '2', 1)];
			const result = splitChordalDivisi(flatParts, notes, []);

			expect(desk(result.notes, 'soprano-1')).toEqual([
				[0, 67],
				[1000, 72]
			]);
			expect(desk(result.notes, 'soprano-2')).toEqual([
				[0, 67],
				[1500, 64]
			]);
		});

		it('falls back to the onset rule for the whole part when any measure has 3+ voices', () => {
			const notes: MIDINote[] = [
				vnote(72, 0, '1', 0),
				vnote(67, 500, '2', 0),
				vnote(60, 750, '3', 0, 250),
				vnote(74, 1000, '1', 1),
				vnote(62, 1500, '2', 1)
			];
			const result = splitChordalDivisi(flatParts, notes, []);

			// No 2-note onset anywhere, so the onset rule never splits.
			expect(result.parts).toEqual(flatParts);
			expect(result.notes).toEqual(notes);
		});

		it('sends a lyric only to the desk whose voice attacks there, and to both when both do', () => {
			const notes: MIDINote[] = [
				vnote(77, 0, '22', 0, 500), // desk 2 alone at 0
				vnote(79, 500, '21', 0, 500), // both attack at 500
				vnote(72, 500, '22', 0, 500)
			];
			const lyrics: MIDILyricEvent[] = [
				{ text: 'Still', timeMs: 0, partId: 'soprano' },
				{ text: 'is', timeMs: 500, partId: 'soprano' }
			];
			const result = splitChordalDivisi(flatParts, notes, lyrics);

			expect(result.lyrics).toEqual([
				{ text: 'Still', timeMs: 0, partId: 'soprano-2' },
				{ text: 'is', timeMs: 500, partId: 'soprano-1' },
				{ text: 'is', timeMs: 500, partId: 'soprano-2' }
			]);
		});

		it("sends a lyric that knows its voice to that voice's desk, even when both voices attack there", () => {
			const notes: MIDINote[] = [
				vnote(82, 0, '21', 0, 1000), // Bb5 held, ending one phrase...
				vnote(78, 0, '22', 0, 500), // ...while Gb5 starts the next
				vnote(78, 500, '22', 0, 500)
			];
			const lyrics: MIDILyricEvent[] = [
				{ text: 'air.', timeMs: 0, partId: 'soprano', sourceVoice: '21', measureIndex: 0 },
				{ text: "'Way", timeMs: 0, partId: 'soprano', sourceVoice: '22', measureIndex: 0 }
			];
			const result = splitChordalDivisi(flatParts, notes, lyrics);

			expect(result.lyrics.map((l) => [l.text, l.partId])).toEqual([
				['air.', 'soprano-1'],
				["'Way", 'soprano-2']
			]);
		});
	});
});

describe('mergeSplitDesksForDisplay', () => {
	function activeStates(parts: VoicePartInfo[]): Record<MixPart, VisualState> {
		return Object.fromEntries(parts.map((p) => [p.id, 'active' as VisualState]));
	}

	it('reverses a clean 2-note-onset split back into one chord on the base id', () => {
		const notes: MIDINote[] = [
			note(67, 0, 'soprano'), // G4
			note(60, 0, 'soprano'), // C4
			note(69, 500, 'soprano'), // A4
			note(62, 500, 'soprano') // D4
		];
		const split = splitChordalDivisi(flatParts, notes, []);
		const result = mergeSplitDesksForDisplay(split.parts, split.notes, split.lyrics, activeStates(split.parts));

		expect(result.parts.map((p) => p.id)).toEqual(['soprano', 'alto', 'tenor', 'bass', 'accompaniment']);
		expect(result.parts.find((p) => p.id === 'soprano')).toEqual({
			id: 'soprano',
			base: 'soprano',
			subIndex: undefined,
			label: 'Soprano'
		});

		const sopranoNotes = result.notes.filter((n) => n.partId === 'soprano');
		expect(sopranoNotes.map((n) => n.pitch).sort((a, b) => a - b)).toEqual([60, 62, 67, 69]);
		expect(result.notes.some((n) => n.partId === 'soprano-1' || n.partId === 'soprano-2')).toBe(false);
	});

	it('reverses a unison-duplicated onset into one note, not two', () => {
		const notes: MIDINote[] = [
			note(67, 0, 'alto'), // 2-note onset
			note(60, 0, 'alto'),
			note(64, 500, 'alto') // 1-note (unison) onset, duplicated onto both desks by the split
		];
		const split = splitChordalDivisi(flatParts, notes, []);
		const result = mergeSplitDesksForDisplay(split.parts, split.notes, split.lyrics, activeStates(split.parts));

		const altoNotes = result.notes.filter((n) => n.partId === 'alto');
		expect(altoNotes.filter((n) => n.startMs === 500)).toHaveLength(1);
		expect(altoNotes.filter((n) => n.startMs === 500)[0].pitch).toBe(64);
		expect(altoNotes).toHaveLength(3); // 2 notes from the chord onset + 1 deduped unison note
	});

	it('dedupes a lyric duplicated onto both desks back to one', () => {
		const notes: MIDINote[] = [note(67, 0, 'soprano'), note(60, 0, 'soprano')];
		const lyrics: MIDILyricEvent[] = [{ text: 'Glo-', timeMs: 0, partId: 'soprano' }];
		const split = splitChordalDivisi(flatParts, notes, lyrics);
		const result = mergeSplitDesksForDisplay(split.parts, split.notes, split.lyrics, activeStates(split.parts));

		expect(result.lyrics).toEqual([{ text: 'Glo-', timeMs: 0, partId: 'soprano', desks: [1, 2] }]);
	});

	it('tags each merged note with the desk(s) it came from', () => {
		const notes: MIDINote[] = [
			note(67, 0, 'soprano'), // 2-note onset: G4 -> desk 1, C4 -> desk 2
			note(60, 0, 'soprano'),
			note(64, 500, 'soprano') // unison clone on both desks
		];
		const split = splitChordalDivisi(flatParts, notes, []);
		const result = mergeSplitDesksForDisplay(split.parts, split.notes, split.lyrics, activeStates(split.parts));

		expect(result.notes.map((n) => [n.pitch, n.desks])).toEqual([
			[67, [1]],
			[60, [2]],
			[64, [1, 2]]
		]);
	});

	it('is a no-op when there is no split pair to merge', () => {
		const notes: MIDINote[] = [note(60, 0, 'tenor')];
		const result = mergeSplitDesksForDisplay(flatParts, notes, [], activeStates(flatParts));

		expect(result.parts).toEqual(flatParts);
		expect(result.notes).toEqual(notes);
	});

	it('leaves a file-named divisi split alone (not produced by splitChordalDivisi)', () => {
		// Same "Soprano 1"/"Soprano 2" shape a real two-staff source file
		// produces via `assignVoiceParts` -- no `autoSplit` flag, since the
		// file named this split itself rather than `splitChordalDivisi`
		// inventing it for mixer purposes only.
		const namedSplitParts: VoicePartInfo[] = [
			{ id: 'soprano-1', base: 'soprano', subIndex: 1, label: 'Soprano 1' },
			{ id: 'soprano-2', base: 'soprano', subIndex: 2, label: 'Soprano 2' },
			{ id: 'alto', base: 'alto', label: 'Alto' },
			{ id: 'tenor', base: 'tenor', label: 'Tenor' },
			{ id: 'bass', base: 'bass', label: 'Bass' },
			{ id: 'accompaniment', base: 'accompaniment', label: 'Accompaniment' }
		];
		const notes: MIDINote[] = [note(67, 0, 'soprano-1'), note(60, 0, 'soprano-2')];
		const result = mergeSplitDesksForDisplay(namedSplitParts, notes, [], activeStates(namedSplitParts));

		expect(result.parts).toEqual(namedSplitParts);
		expect(result.notes).toEqual(notes);
	});

	it('does not mutate its inputs', () => {
		const notes: MIDINote[] = [note(67, 0, 'soprano'), note(60, 0, 'soprano')];
		const split = splitChordalDivisi(flatParts, notes, []);
		const partsBefore = JSON.parse(JSON.stringify(split.parts));
		const notesBefore = JSON.parse(JSON.stringify(split.notes));
		const lyricsBefore = JSON.parse(JSON.stringify(split.lyrics));
		const statesBefore = activeStates(split.parts);
		const statesBeforeCopy = { ...statesBefore };

		mergeSplitDesksForDisplay(split.parts, split.notes, split.lyrics, statesBefore);

		expect(split.parts).toEqual(partsBefore);
		expect(split.notes).toEqual(notesBefore);
		expect(split.lyrics).toEqual(lyricsBefore);
		expect(statesBefore).toEqual(statesBeforeCopy);
	});

	describe('visual state merge rule', () => {
		const cases: [VisualState, VisualState, VisualState][] = [
			['off', 'off', 'off'],
			['muted', 'muted', 'muted'],
			['active', 'active', 'active'],
			['active', 'muted', 'active'],
			['muted', 'active', 'active'],
			['off', 'active', 'active'],
			['active', 'off', 'active'],
			['off', 'muted', 'active'],
			['muted', 'off', 'active']
		];

		it.each(cases)('desk1=%s, desk2=%s -> %s', (desk1State, desk2State, expected) => {
			const notes: MIDINote[] = [note(67, 0, 'soprano'), note(60, 0, 'soprano')];
			const split = splitChordalDivisi(flatParts, notes, []);
			const states = activeStates(split.parts);
			states['soprano-1'] = desk1State;
			states['soprano-2'] = desk2State;

			const result = mergeSplitDesksForDisplay(split.parts, split.notes, split.lyrics, states);

			expect(result.visualStates['soprano']).toBe(expected);
		});
	});
});
