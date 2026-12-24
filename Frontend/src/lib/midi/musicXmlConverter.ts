import {
	mergeSplitDesksForDisplay,
	type DisplayDesk,
	type DisplayLyric,
	type DisplayNote
} from '../notation/voicePartAssignment.ts';
import type {
	MIDILyricEvent,
	MIDINote,
	MIDITimeSignature,
	MixBase,
	MixPart,
	ParsedMIDI,
	VisualState,
	VoicePart,
	VoicePartInfo
} from './types.ts';

/**
 * Converts one voice part's notes from `ParsedMIDI` into a MusicXML document
 * that the score view (notation-engine) can render. Ported from the iOS app's
 * `MusicXMLConverter.swift` — same quantization/tie/measure algorithm, same
 * known limitations (see below), now running client-side.
 *
 * MIDI only carries millisecond timing, not a written rhythm, so this
 * quantizes every note's start/duration onto a fixed sixteenth-note grid
 * derived from the file's initial tempo — the "fixed grid snap" approach.
 * That's a real simplification: genuinely free/expressive timing, or a file
 * with tempo/meter changes mid-piece, can come out misnotated. It covers the
 * steady-tempo choral repertoire this app targets.
 *
 * Pitch spelling (sharps vs. flats) is a flat lookup table picked by the
 * sign of the key signature's fifths count, not a real harmonic-spelling
 * algorithm — so a chromatic accidental can come out enharmonically "wrong"
 * even though the pitch itself is correct. Good enough to read from, not
 * concert-hall-accurate.
 */
export class NoNotesForVoicePartError extends Error {
	constructor(part: MixPart) {
		super(`No notes for voice part: ${part}`);
	}
}

/** One grid unit = a sixteenth note = one MusicXML `<divisions>` tick
 * (divisions is fixed at 4 per quarter note below, so a unit count *is* a
 * MusicXML duration value directly — no rescaling needed). */
const UNITS_PER_WHOLE_NOTE = 16;
const DIVISIONS_PER_QUARTER = 4;

export interface ConvertResult {
	xml: string;
	/** How many milliseconds of real time correspond to one whole note at
	 * this file's tempo. The score view's cursor takes its position as a
	 * timestamp in whole notes (`positionWholeNotes`), so the player
	 * converts `currentPositionMs / msPerWholeNote` to drive it: a
	 * continuous mapping, not a per-note lookup table, so it works the same
	 * whether one part or all four are on screen. */
	msPerWholeNote: number;
	/** One entry per emitted `<part>`, same order, so a caller doing
	 * per-staff dimming doesn't have to re-derive which desks got merged. */
	staffVisualStates: VisualState[];
	/** Each emitted `<part>`'s base voice, same order (merged desks share
	 * their base), so a caller can find the singer's own staff. */
	staffBases: MixBase[];
	/** Each emitted `<part>`'s mixer ids, same order: one id, or both desks
	 * of an auto-split divisi merged back onto one staff, so a caller can
	 * mute exactly what a staff shows. */
	staffMixParts: MixPart[][];
	/** Per staff, the part ids a mark drawn on it can be filed under: the
	 * staff's own id first, then any split desks merged into it. */
	staffKeys: MixPart[][];
}

/** Fallback color applied to non-selected notes in highlighted mode, as a
 * standard MusicXML `color` attribute (see `noteXML`). Callers can
 * override it to match the active app theme. The score view paints muted
 * staves itself from `staffVisualStates`, so this is for the document's
 * other readers. */
export const MUTED_NOTE_COLOR = '#686b7a';

export function convert(parsed: ParsedMIDI, partId: MixPart): ConvertResult {
	const info = parsed.parts.find((p) => p.id === partId);
	if (!info || notesForId(parsed, partId).length === 0) throw new NoNotesForVoicePartError(partId);

	const unitMs = msPerUnit(parsed.tempoBPM);
	const grid = measureGridFor(parsed, unitMs);
	const notes = notesForPart(parsed, info, unitMs);
	const measureUnitSpans = measuresFor(notes, unitMs, grid);
	const useFlats = parsed.keySignatureFifths < 0;
	const attributes = attributesXML(parsed.timeSignature, parsed.keySignatureFifths, info.base);

	const body = bodyXML(measureUnitSpans.map((pieces) => [pieces]), grid, useFlats, attributes);
	const xml = scoreXML([{ id: 'P1', name: info.label, body }]);
	return { xml, msPerWholeNote: unitMs * UNITS_PER_WHOLE_NOTE, staffVisualStates: ['active'], staffBases: [info.base], staffMixParts: [[info.id]], staffKeys: [[info.id]] };
}

/**
 * Converts every voice part into one multi-part score, one `<part>` per
 * mixer bucket in `parsed.parts` order, all padded to the same shared
 * measure count so barlines line up vertically across staves — needed for
 * the flat and highlighted display modes, where every part is visible at
 * once. A part with no notes at all in the file still gets its full share
 * of rest-only measures rather than being omitted, so every mode shows a
 * consistent grid regardless of what a given file actually uses.
 * `convertAllParts` is now a preset wrapper around `convertVisualParts`,
 * which can omit hidden voices and tint muted voices with the active theme
 * color. `highlightedPart` is base-level — every desk of a split voice
 * highlights together, since "my part" is a file-independent choice (see
 * `+page.svelte`'s mix presets, which follow the same rule). */
export function convertAllParts(parsed: ParsedMIDI, highlightedPart?: VoicePart, mutedNoteColor = MUTED_NOTE_COLOR): ConvertResult {
	const visualStates = Object.fromEntries(
		parsed.parts.map((part) => [
			part.id,
			highlightedPart && part.base !== highlightedPart ? 'muted' : 'active'
		])
	) as Record<MixPart, VisualState>;
	return convertVisualParts(parsed, visualStates, mutedNoteColor);
}

export function convertVisualParts(
	parsed: ParsedMIDI,
	visualStates: Record<MixPart, VisualState>,
	mutedNoteColor = MUTED_NOTE_COLOR
): ConvertResult {
	// Score display only ever wants one staff per base voice — a chordal
	// divisi that `splitChordalDivisi` auto-split purely for independent
	// mixer control gets collapsed back to one combined part here, without
	// touching `parsed`/`visualStates` themselves (the mixer keeps reading
	// the split desks). See `mergeSplitDesksForDisplay`'s doc comment.
	const merged = mergeSplitDesksForDisplay(parsed.parts, parsed.notes, parsed.lyrics, visualStates);
	const displayParsed: ParsedMIDI = { ...parsed, parts: merged.parts, notes: merged.notes, lyrics: merged.lyrics };
	const displayVisualStates = merged.visualStates;

	const unitMs = msPerUnit(displayParsed.tempoBPM);
	const grid = measureGridFor(displayParsed, unitMs);
	const useFlats = displayParsed.keySignatureFifths < 0;
	const visibleParts = displayParsed.parts.filter((part) => displayVisualStates[part.id] !== 'off');

	if (visibleParts.length === 0) throw new Error('No visible voice parts selected.');

	const measureUnitSpansByPart = new Map<MixPart, Measure[]>();
	for (const part of visibleParts) {
		const deskNotes = merged.notes.filter((n) => n.partId === part.id && n.desks);
		if (deskNotes.length > 0) {
			const deskLyrics = merged.lyrics.filter((l) => l.partId === part.id);
			measureUnitSpansByPart.set(part.id, deskMeasuresFor(deskNotes, deskLyrics, unitMs, grid));
			continue;
		}
		const notes = notesForPart(displayParsed, part, unitMs);
		measureUnitSpansByPart.set(part.id, measuresFor(notes, unitMs, grid).map((pieces) => [pieces]));
	}

	const sharedMeasureCount = Math.max(1, ...[...measureUnitSpansByPart.values()].map((m) => m.length));
	for (const part of visibleParts) {
		const spans = measureUnitSpansByPart.get(part.id)!;
		while (spans.length < sharedMeasureCount) spans.push([restMeasureAt(spans.length, grid)]);
	}

	const parts = visibleParts.map((part, index) => {
		const attributes = attributesXML(displayParsed.timeSignature, displayParsed.keySignatureFifths, part.base);
		const color = displayVisualStates[part.id] === 'muted' ? mutedNoteColor : undefined;
		const body = bodyXML(measureUnitSpansByPart.get(part.id)!, grid, useFlats, attributes, color);
		return { id: `P${index + 1}`, name: part.label, body };
	});

	// A merged staff's id is its base voice, which no mixer part has.
	const staffMixParts = visibleParts.map((part) =>
		parsed.parts.some((mix) => mix.id === part.id)
			? [part.id]
			: parsed.parts.filter((mix) => mix.autoSplit && mix.base === part.id).map((mix) => mix.id)
	);

	return {
		xml: scoreXML(parts),
		msPerWholeNote: unitMs * UNITS_PER_WHOLE_NOTE,
		staffVisualStates: visibleParts.map((part) => displayVisualStates[part.id]),
		staffBases: visibleParts.map((part) => part.base),
		staffMixParts,
		staffKeys: visibleParts.map((part, i) => [...new Set([part.id, ...staffMixParts[i]])])
	};
}

function notesForId(parsed: ParsedMIDI, partId: MixPart): MIDINote[] {
	return parsed.notes.filter((n) => n.partId === partId).sort((a, b) => a.startMs - b.startMs);
}

type TimedNote = Pick<MIDINote, 'pitch' | 'startMs' | 'durationMs'> & { lyric: string | null };

/** Accompaniment has no lyrics of its own (see `MIDILyricEvent`, which is
 * always attached to a voice part), so its notes pass through untouched;
 * named voice parts get theirs paired up by `attachLyrics`. */
function notesForPart(parsed: ParsedMIDI, part: VoicePartInfo, unitMs: number): TimedNote[] {
	if (part.base === 'accompaniment') return parsed.backingNotes.map((n) => ({ ...n, lyric: null }));
	return attachLyrics(notesForId(parsed, part.id), lyricsForId(parsed, part.id), unitMs);
}

function lyricsForId(parsed: ParsedMIDI, partId: MixPart): MIDILyricEvent[] {
	return parsed.lyrics.filter((l) => l.partId === partId);
}

/**
 * Pairs each lyric event with the note whose onset it most closely matches
 * (nearest match within half a grid unit, greedily consuming each lyric
 * event at most once). MIDI lyric meta-events are ordinary standalone
 * events, not a structural link to a note, but choral SMFs overwhelmingly
 * emit one right at the tick of the note it's sung on — matching by nearest
 * timestamp (rather than requiring an exact ms match) tolerates the small
 * rounding drift the parser's tick-to-ms conversion can introduce. Notes
 * with no matching event simply carry no lyric; this is a "show what we
 * can" feature, not a strict validator, so an unmatched lyric event (e.g. a
 * melisma marker with no distinct note of its own) is silently dropped
 * rather than surfaced as an error.
 */
function attachLyrics(notes: MIDINote[], lyricEvents: MIDILyricEvent[], unitMs: number): TimedNote[] {
	const tolerance = unitMs / 2;
	const remaining = [...lyricEvents];
	return [...notes]
		.sort((a, b) => a.startMs - b.startMs)
		.map((note) => {
			let bestIndex = -1;
			let bestDelta = tolerance;
			for (let i = 0; i < remaining.length; i++) {
				const delta = Math.abs(remaining[i].timeMs - note.startMs);
				if (delta <= bestDelta) {
					bestDelta = delta;
					bestIndex = i;
				}
			}
			const lyric = bestIndex >= 0 ? remaining.splice(bestIndex, 1)[0].text : null;
			return { pitch: note.pitch, startMs: note.startMs, durationMs: note.durationMs, lyric };
		});
}

/** One measure as written: one piece list per `<voice>`. A single entry is
 * the plain chord stream every part has always used (no `<voice>`/`<stem>`
 * written); two entries are a merged divisi staff's desks written as
 * independent voices (see `deskMeasuresFor`). */
type Measure = MeasurePiece[][];

function restPieces(units: number): MeasurePiece[] {
	return [{ durationUnits: units, pitches: null, lyric: null, continuesFromPrevious: false, continuesToNext: false }];
}

/** A whole-measure rest for measure `index` of `grid`: pickup-length for
 * measure 0 of a piece that opens with a pickup, a full bar otherwise. */
function restMeasureAt(index: number, grid: MeasureGrid): MeasurePiece[] {
	return restPieces(index === 0 ? grid.firstMeasureUnits : grid.unitsPerMeasure);
}

/**
 * Measures for a staff `mergeSplitDesksForDisplay` merged from two
 * auto-split desks. Each desk gets its own timeline, built once for the
 * whole part and split at barlines, so a note one desk holds while the
 * other moves keeps its real length and ties across barlines within its
 * own voice. Grouping both desks' onsets into one chord stream (the plain
 * path) would instead stretch every chord to its longest note and shove
 * the moving notes into whatever time is left.
 *
 * Mode is chosen per measure: where both desks' pieces line up exactly
 * (same durations, rests and ties) the measure is zipped back into one
 * chord stream, same output as an unsplit chordal part; otherwise the desks
 * are written as voice 1 (stems up) and voice 2 (stems down). A desk silent
 * for a whole two-voice measure still writes a full-measure rest, since
 * every voice has to fill the measure. A chord measure tied to a
 * neighboring two-voice measure is written as two voices too, so each tie
 * stays within one voice on both sides of the barline.
 */
function deskMeasuresFor(
	notes: DisplayNote[],
	lyrics: DisplayLyric[],
	unitMs: number,
	grid: MeasureGrid
): Measure[] {
	const deskMeasures = ([1, 2] as DisplayDesk[]).map((desk) => {
		const deskNotes = notes.filter((n) => n.desks?.includes(desk));
		const deskLyrics = lyrics.filter((l) => l.desks?.includes(desk));
		return measuresFor(attachLyrics(deskNotes, deskLyrics, unitMs), unitMs, grid);
	});
	const count = Math.max(...deskMeasures.map((m) => m.length));
	const [upper, lower] = deskMeasures.map((m) =>
		Array.from({ length: count }, (_, i) => m[i] ?? restMeasureAt(i, grid))
	);

	const twoVoice = upper.map((pieces, i) => !sameRhythm(pieces, lower[i]));
	const tiedInto = (i: number, flag: 'continuesFromPrevious' | 'continuesToNext') =>
		[...upper[i], ...lower[i]].some((piece) => piece[flag]);
	for (let changed = true; changed; ) {
		changed = false;
		for (let i = 0; i < count; i++) {
			if (twoVoice[i]) continue;
			const tiedToTwoVoice =
				(twoVoice[i - 1] && tiedInto(i, 'continuesFromPrevious')) ||
				(twoVoice[i + 1] && tiedInto(i, 'continuesToNext'));
			if (tiedToTwoVoice) {
				twoVoice[i] = true;
				changed = true;
			}
		}
	}

	return upper.map((pieces, i) =>
		twoVoice[i] ? [pieces, withoutSharedLyrics(pieces, lower[i])] : [zipChords(pieces, lower[i])]
	);
}

function sameRhythm(a: MeasurePiece[], b: MeasurePiece[]): boolean {
	return (
		a.length === b.length &&
		a.every(
			(piece, i) =>
				piece.durationUnits === b[i].durationUnits &&
				(piece.pitches === null) === (b[i].pitches === null) &&
				piece.continuesFromPrevious === b[i].continuesFromPrevious &&
				piece.continuesToNext === b[i].continuesToNext
		)
	);
}

/** Folds two rhythm-identical desks (see `sameRhythm`) into one chord
 * stream: the pitches are unioned, and one syllable per onset is kept,
 * desk 1's first. */
function zipChords(upper: MeasurePiece[], lower: MeasurePiece[]): MeasurePiece[] {
	return upper.map((piece, i) => {
		const other = lower[i];
		const pitches =
			piece.pitches && other.pitches ? [...new Set([...piece.pitches, ...other.pitches])].sort((a, b) => a - b) : null;
		return { ...piece, pitches, lyric: piece.lyric ?? other.lyric };
	});
}

/** Drops voice 2's syllable wherever voice 1 sings the same text at the
 * same moment: `splitChordalDivisi` gives a lyric to both desks when both
 * attack under it, and it should only print once. */
function withoutSharedLyrics(upper: MeasurePiece[], lower: MeasurePiece[]): MeasurePiece[] {
	const upperLyrics = new Map<number, string>();
	let offset = 0;
	for (const piece of upper) {
		if (piece.lyric !== null && !piece.continuesFromPrevious) upperLyrics.set(offset, piece.lyric);
		offset += piece.durationUnits;
	}
	offset = 0;
	return lower.map((piece) => {
		const shared = piece.lyric !== null && upperLyrics.get(offset) === piece.lyric;
		offset += piece.durationUnits;
		return shared ? { ...piece, lyric: null } : piece;
	});
}

function msPerUnit(tempoBPM: number): number {
	return 60_000 / tempoBPM / DIVISIONS_PER_QUARTER;
}

function unitsPerMeasureFor(timeSignature: MIDITimeSignature): number {
	return timeSignature.numerator * (UNITS_PER_WHOLE_NOTE / timeSignature.denominator);
}

/** Where the barlines fall on the unit grid. Every measure is
 * `unitsPerMeasure` long except the first, which is `firstMeasureUnits`:
 * the same full bar for a piece that starts on a downbeat, or a shorter
 * pickup (anacrusis) for one whose score opens with an incomplete measure,
 * e.g. "Ezekiel Saw de Wheel"'s eighth-note pickup. Without that offset
 * every barline after a pickup lands late by the pickup's length and the
 * measure numbers drift one off the printed score. */
interface MeasureGrid {
	unitsPerMeasure: number;
	firstMeasureUnits: number;
	/** Whether `firstMeasureUnits` is a real pickup, i.e. shorter than a
	 * full bar. Numbers it measure 0 (see `bodyXML`). */
	hasPickup: boolean;
}

/** Only `ParsedMIDI.pickupMs` can mark a pickup (MIDI files never carry
 * one), and only a pickup that still rounds to a partial bar on this grid
 * counts: one that snaps to nothing or to a whole bar is just an ordinary
 * downbeat start. No note times shift either way, since the parser already
 * starts the pickup's first note at 0ms; only the barlines move. */
function measureGridFor(parsed: ParsedMIDI, unitMs: number): MeasureGrid {
	const unitsPerMeasure = unitsPerMeasureFor(parsed.timeSignature);
	const pickupUnits = Math.round((parsed.pickupMs ?? 0) / unitMs);
	const hasPickup = pickupUnits > 0 && pickupUnits < unitsPerMeasure;
	return { unitsPerMeasure, firstMeasureUnits: hasPickup ? pickupUnits : unitsPerMeasure, hasPickup };
}

function measuresFor(notes: TimedNote[], unitMs: number, grid: MeasureGrid): MeasurePiece[][] {
	const timeline = buildTimeline(notes, unitMs, grid);
	return splitAtMeasureBoundaries(timeline, grid);
}

// MARK: - Grid quantization

interface GridEvent {
	startUnit: number;
	durationUnits: number;
	pitches: number[] | null; // null = rest; multiple pitches = MusicXML chord
	lyric: string | null;
}

/**
 * Snaps each note to the nearest grid unit, then fills every gap between
 * notes (including before the first one) with a rest so the whole part is a
 * contiguous, gap-free timeline — MusicXML has no concept of silent/
 * undefined time within a measure. Also pads a final trailing rest so the
 * last measure comes out full: a file's closing beats of silence are rarely
 * a real MIDI event (nothing follows to end them against), so without this
 * the last measure would fall short of `unitsPerMeasure` and mis-justify in
 * notation software. The remainder is counted from the end of the first
 * measure, so a pickup's offset doesn't leave the last measure short too.
 */
function buildTimeline(notes: TimedNote[], unitMs: number, grid: MeasureGrid): GridEvent[] {
	const notesByStartUnit = new Map<number, { endUnit: number; pitch: number; lyric: string | null }[]>();
	for (const note of notes) {
		const startUnit = Math.round(note.startMs / unitMs);
		const endUnit = Math.max(Math.round((note.startMs + note.durationMs) / unitMs), startUnit + 1);
		const entry = { endUnit, pitch: note.pitch, lyric: note.lyric };
		const existing = notesByStartUnit.get(startUnit);
		if (existing) existing.push(entry);
		else notesByStartUnit.set(startUnit, [entry]);
	}

	const quantized: { startUnit: number; endUnit: number; pitches: number[]; lyric: string | null }[] = [];
	let cursor = 0;
	for (const [rawStartUnit, onsetNotes] of [...notesByStartUnit.entries()].sort(([a], [b]) => a - b)) {
		let startUnit = rawStartUnit;
		let endUnit = Math.max(...onsetNotes.map((note) => note.endUnit));
		// Rounding two adjacent onsets onto a tiny negative gap can make
		// them overlap. Clamp whole onsets, not individual notes, so notes
		// that genuinely start together can remain a displayed chord.
		startUnit = Math.max(startUnit, cursor);
		endUnit = Math.max(endUnit, startUnit + 1);
		const pitches = [...new Set(onsetNotes.map((note) => note.pitch))].sort((a, b) => a - b);
		// One syllable per onset, not per pitch in the onset's chord — a
		// divisi split within a part still sings the same word together.
		const lyric = onsetNotes.find((note) => note.lyric !== null)?.lyric ?? null;
		quantized.push({ startUnit, endUnit, pitches, lyric });
		cursor = endUnit;
	}

	const timeline: GridEvent[] = [];
	let unitCursor = 0;
	for (const note of quantized) {
		if (note.startUnit > unitCursor) {
			timeline.push({ startUnit: unitCursor, durationUnits: note.startUnit - unitCursor, pitches: null, lyric: null });
		}
		timeline.push({
			startUnit: note.startUnit,
			durationUnits: note.endUnit - note.startUnit,
			pitches: note.pitches,
			lyric: note.lyric
		});
		unitCursor = note.endUnit;
	}

	// An empty timeline stays empty (the caller pads whole rest measures);
	// otherwise fill up to the next barline. Before the first barline that
	// is just the rest of the first measure, which the double modulo covers
	// too: a cursor short of a pickup's end gives a negative offset.
	const { unitsPerMeasure, firstMeasureUnits } = grid;
	const remainder = (((unitCursor - firstMeasureUnits) % unitsPerMeasure) + unitsPerMeasure) % unitsPerMeasure;
	if (unitCursor > 0 && remainder !== 0) {
		timeline.push({ startUnit: unitCursor, durationUnits: unitsPerMeasure - remainder, pitches: null, lyric: null });
	}
	return timeline;
}

/** One measure-local fragment of a `GridEvent`, after splitting at
 * barlines. `continuesFromPrevious`/`continuesToNext` mark whether this
 * fragment is tied to a sibling fragment of the *same original event* on
 * either side (always false for rests — tying rests is meaningless). */
interface MeasurePiece {
	durationUnits: number;
	pitches: number[] | null;
	lyric: string | null;
	continuesFromPrevious: boolean;
	continuesToNext: boolean;
}

/**
 * Splits any event that straddles a measure boundary into two (or more)
 * pieces at that boundary, and groups the result by measure — MusicXML
 * can't represent a single `<note>` crossing a barline, only two tied notes
 * either side of it.
 */
function splitAtMeasureBoundaries(timeline: GridEvent[], grid: MeasureGrid): MeasurePiece[][] {
	const measures: MeasurePiece[][] = [[]];
	let measureEnd = grid.firstMeasureUnits;

	for (const event of timeline) {
		// How many barline-crossing pieces this event will produce, given
		// where the measure boundary currently sits — computed up front so
		// each piece emitted below can know whether a later piece of the
		// same event follows, for tie continuation.
		const totalPieces = pieceCount(event.startUnit, event.durationUnits, measureEnd, grid.unitsPerMeasure);
		const isNote = event.pitches !== null;

		let remainingStart = event.startUnit;
		let remainingDuration = event.durationUnits;
		let pieceIndex = 0;
		while (remainingDuration > 0) {
			const roomInMeasure = measureEnd - remainingStart;
			const pieceDuration = Math.min(remainingDuration, roomInMeasure);
			measures[measures.length - 1].push({
				durationUnits: pieceDuration,
				pitches: event.pitches,
				lyric: event.lyric,
				continuesFromPrevious: isNote && pieceIndex > 0,
				continuesToNext: isNote && pieceIndex < totalPieces - 1
			});
			remainingStart += pieceDuration;
			remainingDuration -= pieceDuration;
			pieceIndex += 1;
			if (remainingStart >= measureEnd) {
				measureEnd += grid.unitsPerMeasure;
				measures.push([]);
			}
		}
	}
	if (measures.length > 0 && measures[measures.length - 1].length === 0) measures.pop();
	return measures;
}

/** Dry-run of the splitting loop above that only counts how many
 * barline-crossing pieces `duration` units starting at `start` would
 * produce, given that the current measure ends at `measureEnd`. Used as a
 * look-ahead so tie-continuation flags can be set in a single real pass.
 * Taking the current measure's end rather than its start is what lets a
 * short pickup measure come first: every later measure is a full bar. */
function pieceCount(start: number, duration: number, measureEnd: number, unitsPerMeasure: number): number {
	let remainingStart = start;
	let remainingDuration = duration;
	let boundary = measureEnd;
	let count = 0;
	while (remainingDuration > 0) {
		const pieceDuration = Math.min(remainingDuration, boundary - remainingStart);
		remainingStart += pieceDuration;
		remainingDuration -= pieceDuration;
		count += 1;
		if (remainingStart >= boundary) boundary += unitsPerMeasure;
	}
	return count;
}

// MARK: - Rhythm decomposition

interface Chunk {
	units: number;
	type: string;
	dots: number;
}

/** Table of every plain/dotted note value expressible on a sixteenth-note
 * grid within one whole note, largest first, so the greedy decomposition
 * below prefers the fewest/simplest tied fragments. */
const VALUE_TABLE: { units: number; type: string; dots: number }[] = [
	{ units: 16, type: 'whole', dots: 0 },
	{ units: 12, type: 'half', dots: 1 },
	{ units: 8, type: 'half', dots: 0 },
	{ units: 6, type: 'quarter', dots: 1 },
	{ units: 4, type: 'quarter', dots: 0 },
	{ units: 3, type: 'eighth', dots: 1 },
	{ units: 2, type: 'eighth', dots: 0 },
	{ units: 1, type: '16th', dots: 0 }
];

/** Greedily breaks a unit count into standard note values, largest first.
 * Always terminates (the table includes 1) and never produces a remainder,
 * though an odd unit count (e.g. 5 = quarter + 16th) ties across the split
 * rather than picking a beat-aware grouping — a known simplification, see
 * this file's top-level doc comment. */
function decompose(units: number): Chunk[] {
	let remaining = units;
	const chunks: Chunk[] = [];
	while (remaining > 0) {
		const value = VALUE_TABLE.find((v) => v.units <= remaining);
		if (!value) break;
		chunks.push({ units: value.units, type: value.type, dots: value.dots });
		remaining -= value.units;
	}
	return chunks;
}

// MARK: - XML emission

function attributesXML(timeSignature: MIDITimeSignature, keySignatureFifths: number, base: MixBase): string {
	let clefSign: string;
	let clefLine: number;
	let clefOctaveChange: number | null;
	switch (base) {
		case 'soprano':
		case 'alto':
			clefSign = 'G';
			clefLine = 2;
			clefOctaveChange = null;
			break;
		case 'tenor':
			clefSign = 'G';
			clefLine = 2;
			clefOctaveChange = -1; // vocal tenor clef
			break;
		case 'bass':
		case 'accompaniment':
			clefSign = 'F';
			clefLine = 4;
			clefOctaveChange = null;
			break;
	}
	const octaveChangeXML =
		clefOctaveChange !== null ? `\n        <clef-octave-change>${clefOctaveChange}</clef-octave-change>` : '';
	return `      <attributes>
        <divisions>${DIVISIONS_PER_QUARTER}</divisions>
        <key>
          <fifths>${keySignatureFifths}</fifths>
        </key>
        <time>
          <beats>${timeSignature.numerator}</beats>
          <beat-type>${timeSignature.denominator}</beat-type>
        </time>
        <clef>
          <sign>${clefSign}</sign>
          <line>${clefLine}</line>${octaveChangeXML}
        </clef>
      </attributes>
`;
}

/** Sharp/flat spelling per pitch class (index 0 = C), selected by the key
 * signature's sign — see this file's top-level doc comment on the limits of
 * this approach. */
const SHARP_STEPS = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
const SHARP_ALTERS = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
const FLAT_STEPS = ['C', 'D', 'D', 'E', 'E', 'F', 'G', 'G', 'A', 'A', 'B', 'B'];
const FLAT_ALTERS = [0, -1, 0, -1, 0, 0, -1, 0, -1, 0, -1, 0];

function noteXML(
	pitch: number | null,
	chunk: Chunk,
	useFlats: boolean,
	tieStart: boolean,
	tieStop: boolean,
	color?: string,
	isChord = false,
	lyric?: string,
	voice?: number
): string {
	const dotsXML = '\n          <dot/>'.repeat(chunk.dots);
	const chordXML = isChord ? '        <chord/>\n' : '';
	let pitchOrRestXML: string;
	if (pitch !== null) {
		const pitchClass = pitch % 12;
		const octave = Math.floor(pitch / 12) - 1;
		const steps = useFlats ? FLAT_STEPS : SHARP_STEPS;
		const alters = useFlats ? FLAT_ALTERS : SHARP_ALTERS;
		const step = steps[pitchClass];
		const alter = alters[pitchClass];
		const alterXML = alter !== 0 ? `\n          <alter>${alter}</alter>` : '';
		pitchOrRestXML = `      <pitch>
        <step>${step}</step>${alterXML}
        <octave>${octave}</octave>
      </pitch>`;
	} else {
		pitchOrRestXML = '      <rest/>';
	}

	// MusicXML needs both: <tie> is the playback-level tie, <notations>
	// <tied> is what actually draws the tie curve.
	let tieXML = '';
	let tiedNotationsXML = '';
	if (tieStop) {
		tieXML += '\n        <tie type="stop"/>';
		tiedNotationsXML += '\n            <tied type="stop"/>';
	}
	if (tieStart) {
		tieXML += '\n        <tie type="start"/>';
		tiedNotationsXML += '\n            <tied type="start"/>';
	}
	const notationsXML = tiedNotationsXML ? `\n          <notations>${tiedNotationsXML}\n          </notations>` : '';
	// `color` is a standard MusicXML attribute (present on <note> and
	// several other elements), so the "highlighted" display mode's muted
	// voices carry their tint in the document itself. The score view
	// paints muted staves from `staffVisualStates` instead.
	const colorAttrXML = color ? ` color="${color}"` : '';

	// One `<lyric>` per note, MusicXML's standard way to attach sung text —
	// the score view engraves it under the staff, no custom drawing needed.
	const lyricXML = lyric
		? `\n          <lyric number="1">\n            <syllabic>single</syllabic>\n            <text>${escapeXmlText(lyric)}</text>\n          </lyric>`
		: '';

	// Only a multi-voice measure numbers its voices; voice 1 stems up and
	// voice 2 down so the two lines stay legible on one staff.
	const voiceXML = voice !== undefined ? `\n        <voice>${voice}</voice>` : '';
	const stemXML = voice !== undefined && pitch !== null ? `\n        <stem>${voice === 1 ? 'up' : 'down'}</stem>` : '';

	return `      <note${colorAttrXML}>
${chordXML}${pitchOrRestXML}
        <duration>${chunk.units}</duration>${tieXML}${voiceXML}
        <type>${chunk.type}</type>${dotsXML}${stemXML}${notationsXML}${lyricXML}
      </note>
`;
}

/** Escapes the handful of characters that would otherwise break the
 * hand-built XML below — lyric text is the one place in this file that
 * embeds arbitrary file-provided text rather than a controlled value (note
 * names, part names), so it's the one place this matters. */
function escapeXmlText(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Emits one part's `<measure>` elements, shared between the single-part
 * and multi-part conversions. `color`, when given, tints this part's
 * rendered symbols for muted/custom display modes. A measure with more than
 * one voice writes each in turn, numbered, with a `<backup>` back to the
 * barline between them. A pickup is written the way score editors write it,
 * `<measure number="0" implicit="yes">`, so the full bars after it number
 * from 1 and match the printed score; otherwise numbering starts at 1. */
function bodyXML(
	measures: Measure[],
	grid: MeasureGrid,
	useFlats: boolean,
	firstMeasureAttributesXML: string,
	color?: string
): string {
	let body = '';
	measures.forEach((voices, measureIndex) => {
		const isPickup = grid.hasPickup && measureIndex === 0;
		const number = grid.hasPickup ? measureIndex : measureIndex + 1;
		body += `    <measure number="${number}"${isPickup ? ' implicit="yes"' : ''}>\n`;
		if (measureIndex === 0) body += firstMeasureAttributesXML;
		voices.forEach((measureEvents, voiceIndex) => {
			const voice = voices.length > 1 ? voiceIndex + 1 : undefined;
			if (voiceIndex > 0) {
				const backupUnits = voices[voiceIndex - 1].reduce((sum, piece) => sum + piece.durationUnits, 0);
				body += `      <backup>\n        <duration>${backupUnits}</duration>\n      </backup>\n`;
			}
			for (const piece of measureEvents) {
				const chunks = decompose(piece.durationUnits);
				const isNote = piece.pitches !== null;
				chunks.forEach((chunk, chunkIndex) => {
					// A chunk needs a tie to its neighbor whenever there's a
					// sounding note on both sides of the split, either
					// because `decompose` broke one piece into several notated
					// fragments, or because this piece itself is a
					// measure-boundary fragment of a longer original note.
					const tieStop = isNote && (chunkIndex > 0 || piece.continuesFromPrevious);
					const tieStart = isNote && (chunkIndex < chunks.length - 1 || piece.continuesToNext);
					// Only the first note of a chord, on the first written
					// fragment of a tie group, carries the lyric: engraving
					// convention is one syllable per chord/tie group, not one
					// per stacked pitch or tied fragment.
					const lyric = isNote && !tieStop ? (piece.lyric ?? undefined) : undefined;
					if (piece.pitches) {
						piece.pitches.forEach((pitch, pitchIndex) => {
							const pitchLyric = pitchIndex === 0 ? lyric : undefined;
							body += noteXML(pitch, chunk, useFlats, tieStart, tieStop, color, pitchIndex > 0, pitchLyric, voice);
						});
					} else {
						body += noteXML(null, chunk, useFlats, false, false, color, false, undefined, voice);
					}
				});
			}
		});
		body += '    </measure>\n';
	});
	return body;
}

function scoreXML(parts: { id: string; name: string; body: string }[]): string {
	const scorePartsXML = parts
		.map((part) => `    <score-part id="${part.id}">\n      <part-name>${part.name}</part-name>\n    </score-part>\n`)
		.join('');
	const partsXML = parts.map((part) => `  <part id="${part.id}">\n${part.body}  </part>\n`).join('');
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <part-list>
${scorePartsXML}  </part-list>
${partsXML}</score-partwise>`;
}
