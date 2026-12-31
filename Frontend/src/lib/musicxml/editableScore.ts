/**
 * The editable model behind the in-app score correction tools. It keeps the
 * piece's music as a parsed MusicXML `Document` and mutates that DOM in
 * place, so the score view stays a pure view: after every edit the caller
 * hands `serialize()`'s output back to the renderer (notation-engine, via
 * `EngineScoreView`). Mutating the DOM (rather than rebuilding XML from a
 * parsed intermediate) leaves every element the editor never touches
 * (layout hints, structure, whatever an OMR step or another notation
 * program emitted that this app doesn't model) exactly as it came in,
 * which is the whole point for "clean up a rough generated score".
 *
 * Ported from the `omr-editor` branch (F14, where it sat behind an
 * OpenSheetMusicDisplay render), same DOM-mutation approach, no renderer
 * dependency. Edits: transpose a note, turn a note into a rest (measure
 * timing preserved), duration (rewrite `<type>`/`<dot>`/`<duration>`,
 * re-fit the measure), per-note accidentals (rewrite `<pitch><alter>` +
 * `<note><accidental>`), key/clef changes (rewrite
 * `<attributes><key>`/`<clef>`, one measure or a whole bar range via
 * `setClefRange`), and measure-level edits
 * (`insertMeasures`/`deleteMeasures`, the structural
 * add/remove of `<measure>`s). All are in-place DOM mutations on the same
 * `doc` with a `reindex()` afterward, no second model.
 *
 * Construction also runs one normalization pass (`normalizeOpeningClefOrder`)
 * that reorders a measure's opening split-across-`<attributes>` clefs into
 * ascending `number` order, so a renderer that assigns such clefs by
 * document position draws them on the staves the by-`number` clef readers
 * report.
 * This class only ever sees plain MusicXML text: a caller with `.mxl` bytes
 * unpacks them first (`extractMusicXmlText` in `./mxl.ts`).
 */

const STEP_SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_SPELLING: Array<{ step: string; alter: number }> = [
	{ step: 'C', alter: 0 },
	{ step: 'C', alter: 1 },
	{ step: 'D', alter: 0 },
	{ step: 'D', alter: 1 },
	{ step: 'E', alter: 0 },
	{ step: 'F', alter: 0 },
	{ step: 'F', alter: 1 },
	{ step: 'G', alter: 0 },
	{ step: 'G', alter: 1 },
	{ step: 'A', alter: 0 },
	{ step: 'A', alter: 1 },
	{ step: 'B', alter: 0 }
];
const FLAT_SPELLING: Array<{ step: string; alter: number }> = [
	{ step: 'C', alter: 0 },
	{ step: 'D', alter: -1 },
	{ step: 'D', alter: 0 },
	{ step: 'E', alter: -1 },
	{ step: 'E', alter: 0 },
	{ step: 'F', alter: 0 },
	{ step: 'G', alter: -1 },
	{ step: 'G', alter: 0 },
	{ step: 'A', alter: -1 },
	{ step: 'A', alter: 0 },
	{ step: 'B', alter: -1 },
	{ step: 'B', alter: 0 }
];

export interface NotePitch {
	step: string;
	alter: number;
	octave: number;
}

/** The five written-accidental values the editor offers, keyed by `alter`.
 * These are the `<note><accidental>` tokens that pair with each
 * `<pitch><alter>` amount; `natural` is written explicitly (rather than
 * dropping the element) so a corrected note cancels a prior key/measure
 * accidental on the page. */
const ACCIDENTAL_TOKEN: Record<string, string> = {
	'-2': 'double-flat',
	'-1': 'flat',
	'0': 'natural',
	'1': 'sharp',
	'2': 'double-sharp'
};

/** A clef the toolbar can set, as its `<sign>` + `<line>` pair plus an
 * optional `<clef-octave-change>`: `-1` on a G/2 clef is the vocal tenor's
 * treble 8vb. Absent and `0` mean the same plain clef. A clef only says
 * where pitches sit on the staff: MusicXML `<pitch>` is the sounding pitch,
 * so changing a clef never changes what the notes sound. */
export interface ClefSpec {
	sign: string;
	line: number;
	octaveChange?: number;
}

/** Whether two clefs are the same, `octaveChange` 0 and absent alike. */
export function sameClef(a: ClefSpec | null | undefined, b: ClefSpec | null | undefined): boolean {
	if (!a || !b) return false;
	return a.sign === b.sign && a.line === b.line && (a.octaveChange || 0) === (b.octaveChange || 0);
}

/** The five note values the duration editor offers. Tuplets and rarer
 * values (breve, 32nd) are out of scope for this pass; `noteDuration`
 * reports `type: null` when it meets one. `dots` pairs with these: 0, 1, or
 * 2 augmentation dots. */
export type DurationType = 'whole' | 'half' | 'quarter' | 'eighth' | '16th';
const DURATION_TYPES: readonly DurationType[] = ['whole', 'half', 'quarter', 'eighth', '16th'];

/** How many quarter notes one of each `DurationType` lasts, before dots.
 * A whole note at the measure's `<divisions>` is `divisions * 4`; each step
 * down halves it. */
const TYPE_IN_QUARTERS: Record<DurationType, number> = {
	whole: 4,
	half: 2,
	quarter: 1,
	eighth: 0.5,
	'16th': 0.25
};

export interface EditableNote {
	/** Position in document order across every `<note>` in the score. Pitch,
	 * accidental and note-to-rest edits mutate a note in place, so it
	 * survives those; a duration edit can add or drop a following rest (and
	 * measure edits whole bars), which shifts the indices after it. */
	index: number;
	partId: string;
	/** 0-based measure position within the part. */
	measureIndex: number;
	staff: number;
	voice: string;
	/** Absolute onset from the start of the part, in whole notes: the same
	 * unit the score view's `onNoteClick` and the engine's `onsetWholes`
	 * report. */
	onsetWholeNotes: number;
	/** Onset from the start of its own measure, in whole notes. Unlike
	 * `onsetWholeNotes` it does not depend on how long earlier bars are, so
	 * it lines up with a renderer that lays bars end to end by a different
	 * rule (the engine uses the longest voice on any staff of the score). */
	offsetWholeNotes: number;
	isRest: boolean;
	isChord: boolean;
	isGrace: boolean;
	pitch: NotePitch | null;
}

function text(el: Element | null | undefined): string {
	return el?.textContent?.trim() ?? '';
}

function pitchOf(noteEl: Element): NotePitch | null {
	const p = noteEl.querySelector(':scope > pitch');
	if (!p) return null;
	const step = text(p.querySelector(':scope > step'));
	const octave = Number(text(p.querySelector(':scope > octave')));
	const alterText = text(p.querySelector(':scope > alter'));
	if (!step || Number.isNaN(octave)) return null;
	return { step, alter: alterText ? Number(alterText) : 0, octave };
}

/** A pitch's MIDI key (C4 = 60). */
export function toMidi(pitch: NotePitch): number {
	return (pitch.octave + 1) * 12 + STEP_SEMITONE[pitch.step] + pitch.alter;
}

function fromMidi(midi: number, preferFlats: boolean): NotePitch {
	const table = preferFlats ? FLAT_SPELLING : SHARP_SPELLING;
	const spelled = table[((midi % 12) + 12) % 12];
	const octave = Math.floor(midi / 12) - 1;
	return { step: spelled.step, alter: spelled.alter, octave };
}

/** Thrown by the constructor when `DOMParser` can't make sense of the input
 * (`<parsererror>` in the result). The loader turns this into the editor's
 * "couldn't read this file" state. */
export class MusicXmlParseError extends Error {
	constructor(detail: string) {
		super('MusicXML did not parse: ' + detail);
		this.name = 'MusicXmlParseError';
	}
}

export class EditableScore {
	private readonly doc: Document;
	private notes: EditableNote[] = [];
	private readonly elFor = new Map<number, Element>();

	constructor(xml: string) {
		const parsed = new DOMParser().parseFromString(xml, 'application/xml');
		if (parsed.querySelector('parsererror')) {
			throw new MusicXmlParseError(text(parsed.querySelector('parsererror')));
		}
		this.doc = parsed;
		// Runs before the first serialize() (the editor does
		// `workingXml = savedXml = score.serialize()` right after load), so a
		// freshly loaded score is not marked dirty by this reorder.
		this.normalizeOpeningClefOrder();
		this.reindex();
	}

	/**
	 * F17: some OMR output (PlayScore / ReadScoreLib) writes a multi-staff
	 * part's opening clefs across separate consecutive `<attributes>` elements
	 * in descending `number` order (staff 2's F clef in the first block, staff
	 * 1's G clef in the next). Our clef readers (`clefForStaffIn` and friends)
	 * match by `number` and resolve that correctly, but OSMD (the renderer
	 * this was written against) did not: when the
	 * clefs are split one per `<attributes>` it assigns them by document order
	 * (first-seen clef to the top staff), ignoring `number`, so it draws bass
	 * on top and treble on the bottom while the toolbar (reading by `number`)
	 * still says "Treble" for the staff OSMD gave a bass clef. The two disagree.
	 *
	 * This one-off pass, run at construction, reorders each measure's *opening*
	 * numbered `<clef>` elements into ascending `number` order so a renderer
	 * that goes by document order draws them on the staves the by-`number` readers report. It only touches the
	 * unambiguous all-numbered case, leaves the `<attributes>` slots themselves
	 * (and `<divisions>`/`<key>`/`<time>`/`<staves>`/everything else) exactly
	 * where they were, and never disturbs a mid-measure clef change (a `<clef>`
	 * in an `<attributes>` that follows the measure's first note/backup/forward).
	 */
	private normalizeOpeningClefOrder(): void {
		for (const part of Array.from(this.doc.querySelectorAll('score-partwise > part'))) {
			for (const measure of Array.from(part.querySelectorAll(':scope > measure'))) {
				// Collect opening <clef>s: those inside <attributes> children that
				// come before the measure's first <note>/<backup>/<forward>. Stop
				// at the first of those; anything past it is a mid-measure change.
				const opening: Element[] = [];
				for (const child of Array.from(measure.children)) {
					const tag = child.tagName;
					if (tag === 'note' || tag === 'backup' || tag === 'forward') break;
					if (tag !== 'attributes') continue;
					for (const clef of Array.from(child.querySelectorAll(':scope > clef'))) {
						opening.push(clef);
					}
				}
				if (opening.length < 2) continue;

				// Conservative: bail unless every opening clef has a usable numeric
				// `number`. The unnumbered / partly-numbered cases are ambiguous
				// and the by-`number` readers already special-case them.
				const numbers = opening.map((c) => {
					const raw = c.getAttribute('number');
					return raw != null && raw.trim() !== '' ? Number(raw) : NaN;
				});
				if (numbers.some((n) => Number.isNaN(n))) continue;

				// Already strictly ascending in document order: nothing to fix.
				let ascending = true;
				for (let i = 1; i < numbers.length; i++) {
					if (numbers[i] <= numbers[i - 1]) {
						ascending = false;
						break;
					}
				}
				if (ascending) continue;

				// Reorder: drop a marker into each clef's DOM slot, pull the clefs
				// out, then fill the markers with the clefs sorted by `number`, slot
				// for slot. Markers keep this safe even if two clefs ever share one
				// `<attributes>` (a plain nextSibling anchor would dangle there).
				const markers = opening.map((clef) => {
					const marker = this.doc.createComment('clef-slot');
					clef.parentNode?.insertBefore(marker, clef);
					clef.parentNode?.removeChild(clef);
					return marker;
				});
				const sorted = opening
					.map((clef, i) => ({ clef, n: numbers[i] }))
					.sort((a, b) => a.n - b.n)
					.map((entry) => entry.clef);
				for (let i = 0; i < markers.length; i++) {
					markers[i].parentNode?.replaceChild(sorted[i], markers[i]);
				}
			}
		}
	}

	/** Rebuild `notes`/`elFor` by walking every part and accumulating
	 * divisions so each `<note>` gets an absolute whole-note onset. Called
	 * once at construction and again after any structural edit. */
	private reindex(): void {
		this.notes = [];
		this.elFor.clear();
		let index = 0;

		for (const part of Array.from(this.doc.querySelectorAll('score-partwise > part'))) {
			const partId = part.getAttribute('id') ?? '';
			let divisions = 1;
			// In whole notes, not divisions: `<divisions>` can change mid-part.
			let partStartWholes = 0;

			const measures = Array.from(part.querySelectorAll(':scope > measure'));
			for (let measureIndex = 0; measureIndex < measures.length; measureIndex++) {
				const measure = measures[measureIndex];
				let cursor = 0; // divisions from the measure start
				let measureLength = 0;
				let lastOnset = 0; // for <chord> notes, which share the prior onset

				for (const child of Array.from(measure.children)) {
					if (child.tagName === 'attributes') {
						const d = text(child.querySelector(':scope > divisions'));
						if (d) divisions = Number(d);
						continue;
					}
					if (child.tagName === 'backup') {
						cursor -= Number(text(child.querySelector(':scope > duration')));
						continue;
					}
					if (child.tagName === 'forward') {
						cursor += Number(text(child.querySelector(':scope > duration')));
						measureLength = Math.max(measureLength, cursor);
						continue;
					}
					if (child.tagName !== 'note') continue;

					const isChord = child.querySelector(':scope > chord') != null;
					const isGrace = child.querySelector(':scope > grace') != null;
					const isRest = child.querySelector(':scope > rest') != null;
					const durText = text(child.querySelector(':scope > duration'));
					const duration = isGrace || !durText ? 0 : Number(durText);
					const onsetDivisions = isChord ? lastOnset : cursor;
					const staff = Number(text(child.querySelector(':scope > staff')) || '1');
					const voice = text(child.querySelector(':scope > voice')) || '1';

					this.notes.push({
						index,
						partId,
						measureIndex,
						staff,
						voice,
						onsetWholeNotes: partStartWholes + onsetDivisions / (divisions * 4),
						offsetWholeNotes: onsetDivisions / (divisions * 4),
						isRest,
						isChord,
						isGrace,
						pitch: pitchOf(child)
					});
					this.elFor.set(index, child);
					index++;

					if (!isChord && !isGrace) {
						lastOnset = cursor;
						cursor += duration;
						measureLength = Math.max(measureLength, cursor);
					}
				}

				partStartWholes += measureLength / (divisions * 4);
			}
		}
	}

	list(): readonly EditableNote[] {
		return this.notes;
	}

	get(index: number): EditableNote | undefined {
		return this.notes[index];
	}

	/** Move a note by `semitones` (+/- 1 in the editor UI): rewrite
	 * `<step>`/`<alter>`/`<octave>` and sync the drawn `<accidental>`. */
	transpose(index: number, semitones: number): void {
		const el = this.elFor.get(index);
		const pitchEl = el?.querySelector(':scope > pitch');
		const current = el ? pitchOf(el) : null;
		if (!el || !pitchEl || !current) return;

		const next = fromMidi(toMidi(current) + semitones, semitones < 0);
		this.setChild(pitchEl, 'step', next.step);
		if (next.alter === 0) {
			pitchEl.querySelector(':scope > alter')?.remove();
		} else {
			this.setChild(pitchEl, 'alter', String(next.alter), 'octave');
		}
		this.setChild(pitchEl, 'octave', String(next.octave));

		el.querySelector(':scope > accidental')?.remove();
		if (next.alter !== 0) {
			const acc = this.doc.createElement('accidental');
			acc.textContent = next.alter > 0 ? 'sharp' : 'flat';
			const anchor = el.querySelector(':scope > dot:last-of-type') ?? el.querySelector(':scope > type');
			anchor?.after(acc);
		}
		this.reindex();
	}

	/** Delete = turn the note into a rest of the same duration, so nothing
	 * downstream shifts. Chord handling: if this was a chord's anchor note,
	 * promote the next chord member so the chord survives. */
	deleteToRest(index: number): void {
		const el = this.elFor.get(index);
		if (!el) return;

		if (!el.querySelector(':scope > chord')) {
			const sibling = el.nextElementSibling;
			if (sibling?.tagName === 'note') sibling.querySelector(':scope > chord')?.remove();
		}

		for (const tag of [
			'chord',
			'pitch',
			'unpitched',
			'tie',
			'accidental',
			'stem',
			'beam',
			'notations',
			'lyric',
			'notehead'
		]) {
			for (const child of Array.from(el.querySelectorAll(':scope > ' + tag))) child.remove();
		}
		if (!el.querySelector(':scope > rest')) {
			el.insertBefore(this.doc.createElement('rest'), el.firstChild);
		}
		this.reindex();
	}

	/** Insert `count` empty measures (one full-measure rest per staff) into
	 * every part immediately after the 0-based `afterMeasureIndex`: pass
	 * `-1` to insert before the first measure. Each new bar's rest length is
	 * the prevailing `<divisions>` × `<time>` at that point in the part;
	 * `<measure number>` is re-sequenced across every part afterward (see
	 * `renumberMeasures`). These are real `<measure>`s the user then
	 * overwrites (F16 uses them to open room at a failed-OMR-page seam):
	 * nothing marker-ish in the saved MusicXML.
	 *
	 * Inserting before the first bar moves that bar's opening `<attributes>`
	 * (divisions, key, time, clefs) and its `<print>` into the new first bar,
	 * so the score still opens with them: left behind, the new bars would
	 * come before `<divisions>` is ever declared. A pickup there
	 * (`implicit="yes"`) stops being one: the bars go where they were asked
	 * for, the old pickup becomes an ordinary (short) bar, and numbering
	 * starts with the first new bar at the old first full bar's number (1,
	 * or an excerpt's own first number). Left marked, it would be an
	 * uncounted bar in second place, and keeping it first instead would put
	 * the new bars somewhere other than where the user asked.
	 *
	 * Returns `false` without mutating on `count < 1` or an
	 * `afterMeasureIndex` outside `[-1, maxMeasures - 1]`. */
	insertMeasures(afterMeasureIndex: number, count: number): boolean {
		if (!Number.isInteger(count) || count < 1) return false;
		if (!Number.isInteger(afterMeasureIndex)) return false;
		const parts = Array.from(this.doc.querySelectorAll('score-partwise > part'));
		if (parts.length === 0) return false;
		const maxMeasures = Math.max(
			...parts.map((p) => p.querySelectorAll(':scope > measure').length)
		);
		if (afterMeasureIndex < -1 || afterMeasureIndex > maxMeasures - 1) return false;

		const starts = this.countStarts();
		for (const part of parts) {
			const measures = Array.from(part.querySelectorAll(':scope > measure'));
			const refIndex = Math.min(afterMeasureIndex, measures.length - 1);
			const meter = this.prevailingMeterAt(part, refIndex);
			const staffCount = this.stavesCount(part);
			let anchor: Element | null = refIndex >= 0 ? measures[refIndex] : null;
			let first: Element | null = null;
			for (let i = 0; i < count; i++) {
				const measure = this.buildEmptyMeasure(meter, staffCount);
				if (anchor) anchor.after(measure);
				else part.insertBefore(measure, measures[0] ?? null);
				anchor = measure;
				first ??= measure;
			}
			if (refIndex < 0 && first && measures[0]) {
				this.moveOpening(measures[0], first);
				measures[0].removeAttribute('implicit');
			}
		}
		this.renumberMeasures(starts);
		this.reindex();
		return true;
	}

	/** Remove the 0-based `measureIndex` measure from every part: one bar of
	 * `deleteMeasures`, which says what is kept. */
	deleteMeasure(measureIndex: number): boolean {
		return this.deleteMeasures(measureIndex, measureIndex);
	}

	/** Remove the 0-based measures `startMeasureIndex..endMeasureIndex`
	 * (inclusive, either order) from every part, then re-sequence `<measure
	 * number>`. All or nothing: returns `false` without mutating when the
	 * range is out of range for any part, or would leave a part with no
	 * measures at all.
	 *
	 * What the removed bars set still holds after them: every `<attributes>`
	 * child they declared (divisions, key, time, clefs per staff, ...) that
	 * the bar after the range does not open with itself is merged into that
	 * bar's opening `<attributes>`, so deleting bar 1 keeps the part's
	 * divisions and clefs, and deleting a bar with a key change keeps the
	 * new key for the rest of the piece. Page and system breaks
	 * (`<print new-page|new-system>`) and the last tempo the bars set move
	 * along the same way. Deleting the final bars moves the score's closing
	 * barline (a final double bar, a backward repeat) onto the new last bar
	 * when that has no right barline of its own. Ties that ran
	 * into or out of the removed bars lose their dangling half (the `start`
	 * in the bar before, the `stop` in the bar after), and so do slurs,
	 * hairpins, octave lines, pedal lines and the other spanners
	 * (`spannerPairs`); one that runs across the whole cut keeps both ends
	 * and now spans the seam. A volta bracket whose end was cut is closed
	 * on the bar before the cut instead, and one whose start was cut opens
	 * on the bar after it, so the repeat keeps its endings. */
	deleteMeasures(startMeasureIndex: number, endMeasureIndex: number): boolean {
		if (!Number.isInteger(startMeasureIndex) || !Number.isInteger(endMeasureIndex)) return false;
		const start = Math.min(startMeasureIndex, endMeasureIndex);
		const end = Math.max(startMeasureIndex, endMeasureIndex);
		if (start < 0) return false;
		const parts = Array.from(this.doc.querySelectorAll('score-partwise > part'));
		if (parts.length === 0) return false;
		for (const part of parts) {
			const count = part.querySelectorAll(':scope > measure').length;
			if (end >= count || count - (end - start + 1) < 1) return false;
		}
		const starts = this.countStarts();
		for (const part of parts) {
			const measures = Array.from(part.querySelectorAll(':scope > measure'));
			const spans = this.spannerPairs(part);
			const removed = measures.slice(start, end + 1);
			const before = measures[start - 1] ?? null;
			const after = measures[end + 1] ?? null;
			if (after) this.carryForward(part, removed, after);
			else if (before) this.moveClosingBarline(removed[removed.length - 1], before);
			for (const measure of removed) measure.remove();
			if (before) this.dropDanglingTies(before, 'start');
			if (after) this.dropDanglingTies(after, 'stop');
			this.dropOrphanedSpanners(spans, before, after);
		}
		this.renumberMeasures(starts);
		this.reindex();
		return true;
	}

	/** Change the selected note's written duration: rewrite `<type>`, replace
	 * its `<dot>` run, recompute `<duration>` from the measure's active
	 * `<divisions>`, then re-fit the measure so the bar still adds up.
	 *
	 * Returns `false` without mutating when the edit can't be represented
	 * cleanly: a grace note (no `<duration>` to rewrite), a value that isn't
	 * a whole number of `<divisions>` (e.g. a dotted eighth at
	 * `divisions=1`), a no-op (already this type and dot count), or a
	 * lengthening the following rest can't absorb without overwriting a note
	 * or overfilling the bar. The caller turns that into a transient notice.
	 *
	 * Chords: MusicXML gives every note of a chord one shared duration, so
	 * this applies `type`/`dots`/`<duration>` to every member of the chord
	 * the selected note belongs to, not just the clicked notehead.
	 */
	setDuration(index: number, opts: { type: DurationType; dots: 0 | 1 | 2 }): boolean {
		const el = this.elFor.get(index);
		if (!el) return false;
		// Grace notes carry no <duration>; there is nothing to re-fit.
		if (el.querySelector(':scope > grace')) return false;

		const group = this.chordGroup(el);
		const anchor = group[0];
		const durEl = anchor.querySelector(':scope > duration');
		if (!durEl) return false;

		// No-op: already exactly this notation. Refuse so the caller doesn't
		// flag the score dirty for nothing.
		const currentType = text(anchor.querySelector(':scope > type'));
		const currentDots = anchor.querySelectorAll(':scope > dot').length;
		if (currentType === opts.type && currentDots === opts.dots) return false;

		// New <duration> in divisions: the base value for the <type>, times
		// the dotted multiplier (1 dot = 1.5x, 2 dots = 1.75x).
		const divisions = this.activeDivisionsFor(anchor);
		const base = divisions * TYPE_IN_QUARTERS[opts.type];
		const dotMultiplier = 2 - Math.pow(2, -opts.dots);
		const nextDuration = base * dotMultiplier;
		const rounded = Math.round(nextDuration);
		if (rounded <= 0 || Math.abs(nextDuration - rounded) > 1e-9) return false;

		const delta = rounded - Number(text(durEl));

		// Walk the same-voice run that follows the chord in this measure and
		// collect the rests before the next pitched note. A <backup>,
		// <forward>, or pitched note ends the run. Those rests are the only
		// slack we can spend (note got longer) or stretch (note got shorter).
		const voice = text(anchor.querySelector(':scope > voice'));
		const last = group[group.length - 1];
		const followingRests: Element[] = [];
		for (let sib = last.nextElementSibling; sib; sib = sib.nextElementSibling) {
			const tag = sib.tagName;
			if (tag === 'backup' || tag === 'forward') break;
			if (tag !== 'note') continue; // <direction>, <barline>, <print>, ...
			const sibVoice = text(sib.querySelector(':scope > voice'));
			if (voice && sibVoice && sibVoice !== voice) break;
			if (!sib.querySelector(':scope > rest')) break; // next pitched note
			followingRests.push(sib);
		}
		const availableRest = followingRests.reduce(
			(sum, r) => sum + Number(text(r.querySelector(':scope > duration'))),
			0
		);
		// Lengthening past the slack would overwrite the next note or spill
		// out of the bar. Refuse before touching the DOM.
		if (delta > 0 && availableRest < delta) return false;

		// Past this point the edit is committed; mutate in place.

		// All chord members share one duration / type / dot count.
		for (const member of group) {
			this.setChild(member, 'duration', String(rounded));
			this.setTypeAndDots(member, opts.type, opts.dots);
		}

		if (delta < 0) {
			// Shorter note: hand the freed divisions to the first following
			// rest, or drop in a new rest if there isn't one.
			if (followingRests.length > 0) {
				this.resizeRest(followingRests[0], -delta, divisions);
			} else {
				last.after(this.buildRest(-delta, voice, anchor, divisions));
			}
		} else if (delta > 0) {
			// Longer note: eat into the following rests, removing any it
			// fully consumes.
			let need = delta;
			for (const rest of followingRests) {
				if (need <= 0) break;
				const have = Number(text(rest.querySelector(':scope > duration')));
				if (have <= need) {
					rest.remove();
					need -= have;
				} else {
					this.resizeRest(rest, -need, divisions);
					need = 0;
				}
			}
		}

		this.reindex();
		return true;
	}

	/** The written duration of a note, for the toolbar's active state and
	 * for re-applying with a changed dot count. `type` is `null` when the
	 * `<type>` is outside the editor's five values (breve, 32nd, ...). */
	noteDuration(index: number): { type: DurationType | null; dots: 0 | 1 | 2 } | null {
		const el = this.elFor.get(index);
		if (!el) return null;
		const raw = text(el.querySelector(':scope > type'));
		const type = (DURATION_TYPES as readonly string[]).includes(raw)
			? (raw as DurationType)
			: null;
		const dots = Math.min(2, el.querySelectorAll(':scope > dot').length) as 0 | 1 | 2;
		return { type, dots };
	}

	/** Set the selected note's written accidental and its sounding pitch to
	 * `alter` (one of -2..2). This operates on the *single* selected notehead,
	 * not the whole chord: in MusicXML every `<note>` of a chord carries its
	 * own `<pitch>` and `<accidental>`, so a chord's noteheads are altered one
	 * at a time.
	 *
	 * Two edits land together, both in DTD child order:
	 *  - `<pitch>`: rewrite `<alter>` (after `<step>`, before `<octave>`), or
	 *    remove it when `alter` is 0, keeping `<step>`/`<octave>` untouched so
	 *    only the chromatic inflection moves.
	 *  - `<note>`: set `<accidental>` (after the `<type>`/`<dot>` run, before
	 *    `<time-modification>`/`<stem>`/...) to the token matching `alter`,
	 *    `natural` included.
	 *
	 * Returns `false` without mutating on a rest, on a note with no `<pitch>`
	 * (unpitched percussion), on an `alter` outside -2..2, or on a no-op
	 * (already exactly this alter): the caller turns that into a notice.
	 */
	setAccidental(index: number, alter: number): boolean {
		if (!Number.isInteger(alter) || alter < -2 || alter > 2) return false;
		const el = this.elFor.get(index);
		if (!el) return false;
		if (el.querySelector(':scope > rest')) return false;
		const pitchEl = el.querySelector(':scope > pitch');
		const current = pitchOf(el);
		if (!pitchEl || !current) return false;
		if (current.alter === alter) return false;

		if (alter === 0) {
			pitchEl.querySelector(':scope > alter')?.remove();
		} else {
			this.setChild(pitchEl, 'alter', String(alter), 'octave');
		}

		this.setAccidentalElement(el, ACCIDENTAL_TOKEN[String(alter)]);
		this.reindex();
		return true;
	}

	/** Set the key signature at the selected note's measure across *every*
	 * part: a key change is a global musical event, not a per-staff one.
	 * `fifths` is the signed count of sharps (+) or flats (-), -7..7.
	 *
	 * For each `score-partwise > part`, the `<measure>` at the selected note's
	 * `measureIndex` gets a find-or-created `<attributes>` and, inside it, a
	 * find-or-created `<key>` with **no `number` attribute** (so it applies to
	 * all staves), whose `<fifths>` is set. Parts with fewer measures than the
	 * selected index are skipped. Editing measure 0 rewrites the piece-initial
	 * key; a later measure inserts a key change from that bar onward and leaves
	 * any downstream explicit key changes alone.
	 *
	 * Returns `false` without mutating on a `fifths` outside -7..7 or a no-op
	 * (that `fifths` is already the value in effect at that measure).
	 */
	setKey(index: number, fifths: number): boolean {
		if (!Number.isInteger(fifths) || fifths < -7 || fifths > 7) return false;
		const note = this.notes[index];
		if (!note) return false;
		if (this.keyAt(index) === fifths) return false;

		for (const part of Array.from(this.doc.querySelectorAll('score-partwise > part'))) {
			const measures = Array.from(part.querySelectorAll(':scope > measure'));
			const measure = measures[note.measureIndex];
			if (!measure) continue; // this part is shorter than the selected bar
			const attributes = this.findOrCreateAttributes(measure);
			let key = Array.from(attributes.querySelectorAll(':scope > key')).find(
				(k) => !k.hasAttribute('number')
			);
			if (!key) {
				key = this.doc.createElement('key');
				// <attributes> order: divisions?, key*, time*, staves?, ...: a
				// new <key> goes before the first sibling that follows keys.
				this.insertInAttributes(attributes, key, [
					'time',
					'staves',
					'part-symbol',
					'instruments',
					'clef',
					'staff-details',
					'transpose'
				]);
			}
			// <key> (traditional) order: cancel?, fifths, mode?: keep <fifths>
			// ahead of any <mode>.
			this.setChild(key, 'fifths', String(fifths), 'mode');
		}

		this.reindex();
		return true;
	}

	/** Set the clef for one `part` + `staff` across the inclusive 0-based measure
	 * range `startMeasureIndex..endMeasureIndex` (the review page's clef tool,
	 * over a picked bar range or the whole part). This touches a single
	 * part + staff: unlike a key, a clef is a per-staff choice. Pitches are
	 * left alone, so the notes keep their sound and move on the staff.
	 *
	 * The clef is written at the range start; any *other* explicit `<clef>` for
	 * this staff inside the range (a mid-bar change in the start bar included)
	 * is removed so the whole span reads as one clef;
	 * and, so bars *after* the range keep the clef they had, whatever clef was in
	 * effect just past the range is re-asserted at `endMeasureIndex + 1`: unless
	 * that measure already carries its own clef change, the restored clef equals
	 * `spec`, or the range runs to the end of the part.
	 *
	 * Returns `false` without mutating on an unknown `partId`, a non-integer or
	 * out-of-range `start`/`end`, or a no-op (the range already starts on this
	 * clef and carries no other clef change inside it). */
	setClefRange(
		partId: string,
		staff: number,
		startMeasureIndex: number,
		endMeasureIndex: number,
		spec: ClefSpec
	): boolean {
		if (!Number.isInteger(startMeasureIndex) || !Number.isInteger(endMeasureIndex)) return false;
		const part = this.partById(partId);
		if (!part) return false;
		const measures = Array.from(part.querySelectorAll(':scope > measure'));
		const start = Math.min(startMeasureIndex, endMeasureIndex);
		const end = Math.max(startMeasureIndex, endMeasureIndex);
		if (start < 0 || end >= measures.length) return false;

		const sameSpec = (c: ClefSpec | null): boolean => sameClef(c, spec);

		// The clef bars after the range currently render with: captured before
		// any mutation so it can be re-asserted past the range end.
		const tail = this.clefInEffectAt(part, staff, end + 1);

		// No-op: the range already starts on this clef and carries no other
		// explicit clef change inside it (one *at* the start equal to `spec` is
		// what we would write anyway).
		// A mid-bar clef change in the start bar: every clef for this staff in
		// that bar except the one `applyClefToMeasure` reuses (the first
		// `<attributes>`).
		const startBarLater = (): Element[] => {
			const first = measures[start].querySelector(':scope > attributes');
			const found: Element[] = [];
			for (const attr of Array.from(measures[start].querySelectorAll(':scope > attributes'))) {
				if (attr === first) continue;
				const clef = this.clefForStaffIn(attr, staff);
				if (clef) found.push(clef);
			}
			return found;
		};
		const strays = (): Element[] => [
			...startBarLater(),
			...this.explicitClefsForStaff(measures, start + 1, end, staff)
		];

		if (sameSpec(this.clefInEffectAt(part, staff, start)) && strays().length === 0) {
			return false;
		}

		this.applyClefToMeasure(measures[start], part, staff, spec);

		// Drop any other explicit clef for this staff inside the range so the
		// span is unambiguously `spec`.
		for (const clef of strays()) {
			const attributes = clef.parentElement;
			clef.remove();
			if (attributes && attributes.children.length === 0) attributes.remove();
		}

		// Keep everything past the range visually unchanged.
		if (
			end + 1 < measures.length &&
			tail &&
			!sameSpec(tail) &&
			this.explicitClefsForStaff(measures, end + 1, end + 1, staff).length === 0
		) {
			this.applyClefToMeasure(measures[end + 1], part, staff, tail);
		}

		this.reindex();
		return true;
	}

	/** Every explicit `<clef>` element governing `staff` in an `<attributes>` of
	 * measures `from..to` (inclusive, 0-based) of `measures`: the same
	 * numbered-then-positional rule the clef readers use (`clefForStaffIn`). */
	private explicitClefsForStaff(
		measures: Element[],
		from: number,
		to: number,
		staff: number
	): Element[] {
		const found: Element[] = [];
		for (let i = Math.max(0, from); i <= to && i < measures.length; i++) {
			for (const attr of Array.from(measures[i].querySelectorAll(':scope > attributes'))) {
				const clef = this.clefForStaffIn(attr, staff);
				if (clef) found.push(clef);
			}
		}
		return found;
	}

	/** The clef write behind `setClefRange`: find-or-create the
	 * `<attributes>` and the `<clef>` for `staff` in `measure`, then write
	 * `<sign>`/`<line>` in DTD order, then the `<clef-octave-change>` (written
	 * when nonzero, dropped otherwise). */
	private applyClefToMeasure(measure: Element, part: Element, staff: number, spec: ClefSpec): void {
		const multiStaff = this.stavesCount(part) > 1;
		const attributes = this.findOrCreateAttributes(measure);
		// Reuse the clef that already governs this staff (numbered or positional
		// unnumbered: same rule the readers use) so we never leave a stale
		// second clef for the staff behind.
		let clef = this.clefForStaffIn(attributes, staff);
		if (!clef) {
			clef = this.doc.createElement('clef');
			if (multiStaff) clef.setAttribute('number', String(staff));
			// <attributes> order: ... instruments?, clef*, staff-details*, ...
			this.insertInAttributes(attributes, clef, ['staff-details', 'transpose']);
		}
		// <clef> order: sign, line?, clef-octave-change?: keep <line> ahead of
		// any octave-shift child.
		this.setChild(clef, 'sign', spec.sign, 'line');
		this.setChild(clef, 'line', String(spec.line), 'clef-octave-change');
		if (spec.octaveChange) this.setChild(clef, 'clef-octave-change', String(spec.octaveChange));
		else clef.querySelector(':scope > clef-octave-change')?.remove();
	}

	/** The `<fifths>` in effect for the selected note: scan its part's measures
	 * top-to-bottom for the last `<key>` at or before its measure. `0` when a
	 * `<key>` exists but has no `<fifths>` text; `null` only when no `<key>` is
	 * found at all (or the note/part can't be resolved). Feeds the toolbar's
	 * key readout and the `setKey` no-op guard. */
	keyAt(index: number): number | null {
		const note = this.notes[index];
		if (!note) return null;
		const part = this.partById(note.partId);
		if (!part) return null;
		const measures = Array.from(part.querySelectorAll(':scope > measure'));
		let fifths: number | null = null;
		for (let i = 0; i <= note.measureIndex && i < measures.length; i++) {
			for (const attr of Array.from(measures[i].querySelectorAll(':scope > attributes'))) {
				for (const key of Array.from(attr.querySelectorAll(':scope > key'))) {
					const raw = text(key.querySelector(':scope > fifths'));
					fifths = raw === '' ? 0 : Number(raw);
				}
			}
		}
		return fifths;
	}

	/** The clef in effect for the selected note's staff: the same top-down
	 * scan as `keyAt`, matching the `<clef>` `number` to the note's staff when
	 * the part has more than one staff (an unnumbered clef then belongs to
	 * staff 1). `null` when no clef is found. Feeds the toolbar's clef
	 * active-state. */
	clefAt(index: number): ClefSpec | null {
		const note = this.notes[index];
		if (!note) return null;
		const part = this.partById(note.partId);
		if (!part) return null;
		return this.clefInEffectAt(part, note.staff, note.measureIndex);
	}

	/** The clef in effect for `staff` of `part` at (and including) the measure at
	 * `uptoMeasureIndex`: a top-down scan of every `<attributes><clef>` at or
	 * before it. A `<clef>` with a `number` is matched to `staff`. Unnumbered
	 * `<clef>`s are matched positionally *within their `<attributes>`* (1st ->
	 * staff 1, 2nd -> staff 2, ...): the convention when a multi-staff part
	 * omits `number` (some OMR output does), and still correct for the common
	 * one-clef single-staff case. `null` when no clef is found. Shared by
	 * `clefAt`, `clefAtMeasure`, and `setClefRange`. A measure's opening clef
	 * order is normalized at construction (`normalizeOpeningClefOrder`), so the
	 * serialized model also renders on the right staves in a renderer that
	 * assigns split-across-`<attributes>` clefs by document order rather than
	 * `number` (OSMD did). */
	private clefInEffectAt(part: Element, staff: number, uptoMeasureIndex: number): ClefSpec | null {
		const measures = Array.from(part.querySelectorAll(':scope > measure'));
		let result: ClefSpec | null = null;
		for (let i = 0; i <= uptoMeasureIndex && i < measures.length; i++) {
			for (const attr of Array.from(measures[i].querySelectorAll(':scope > attributes'))) {
				const clef = this.clefForStaffIn(attr, staff);
				if (!clef) continue;
				const sign = text(clef.querySelector(':scope > sign'));
				if (!sign) continue;
				const lineText = text(clef.querySelector(':scope > line'));
				const octaveChange = Number(text(clef.querySelector(':scope > clef-octave-change')) || '0');
				result = { sign, line: lineText === '' ? 0 : Number(lineText) };
				if (octaveChange) result.octaveChange = octaveChange;
			}
		}
		return result;
	}

	/** The `<clef>` inside one `<attributes>` that governs `staff`, or null.
	 * A numbered `<clef>` wins by matching `number`; failing that, unnumbered
	 * `<clef>`s are taken positionally (1st -> staff 1, 2nd -> staff 2, ...),
	 * which also covers the ordinary single unnumbered clef of a one-staff
	 * part. Shared by the clef readers and `applyClefToMeasure`. */
	private clefForStaffIn(attr: Element, staff: number): Element | null {
		const clefs = Array.from(attr.querySelectorAll(':scope > clef'));
		const numbered = clefs.find((c) => {
			const n = c.getAttribute('number');
			return n != null && n !== '' && Number(n) === staff;
		});
		if (numbered) return numbered;
		const unnumbered = clefs.filter((c) => {
			const n = c.getAttribute('number');
			return n == null || n === '';
		});
		return unnumbered[staff - 1] ?? null;
	}

	/** The clef in effect for a part + staff at a 0-based measure index, keyed by
	 * part id rather than by a selected note (`clefAt` needs one; the editor's
	 * clef tool has a bar range instead). `null` on an unknown part or when
	 * no clef is found. */
	clefAtMeasure(partId: string, staff: number, measureIndex: number): ClefSpec | null {
		const part = this.partById(partId);
		if (!part) return null;
		return this.clefInEffectAt(part, staff, measureIndex);
	}

	/** The last 0-based measure index of the run of bars, from `measureIndex`
	 * on, that `staff` of the part reads in the clef in effect at
	 * `measureIndex`: the bar before the next real clef change (a restated
	 * same clef does not end it), or the part's last bar. The clef tool's
	 * default range, so fixing a misread clef covers exactly the bars that
	 * show it. `measureIndex` itself on an unknown part or index. */
	clefRunEnd(partId: string, staff: number, measureIndex: number): number {
		const part = this.partById(partId);
		if (!part) return measureIndex;
		const measures = Array.from(part.querySelectorAll(':scope > measure'));
		if (measureIndex < 0 || measureIndex >= measures.length) return measureIndex;
		const clef = this.clefInEffectAt(part, staff, measureIndex);
		for (let i = measureIndex + 1; i < measures.length; i++) {
			if (this.explicitClefsForStaff(measures, i, i, staff).length === 0) continue;
			if (!sameClef(this.clefInEffectAt(part, staff, i), clef)) return i - 1;
		}
		return measures.length - 1;
	}

	/** The first 0-based measure index after `measureIndex` where any part
	 * states a `<key>`, or `null` when none does: where a `setKey` at
	 * `measureIndex` stops applying, since it leaves later key changes alone.
	 * Lets the key tool say "until bar N" rather than promise "to the end". */
	nextKeyChange(measureIndex: number): number | null {
		let next: number | null = null;
		for (const part of Array.from(this.doc.querySelectorAll('score-partwise > part'))) {
			const measures = Array.from(part.querySelectorAll(':scope > measure'));
			const stop = next ?? measures.length;
			for (let i = measureIndex + 1; i < measures.length && i < stop; i++) {
				if (measures[i].querySelector(':scope > attributes > key')) {
					next = i;
					break;
				}
			}
		}
		return next;
	}

	/** The number of measures in the longest part: the measure count of a
	 * B16-merged score, where every part shares it. Lets the editor's Measures
	 * mode clamp a bar-range selection. */
	measureCount(): number {
		const parts = Array.from(this.doc.querySelectorAll('score-partwise > part'));
		if (parts.length === 0) return 0;
		return Math.max(...parts.map((p) => p.querySelectorAll(':scope > measure').length));
	}

	/** The 0-based measure indices whose `<print new-page="yes">` starts a
	 * new page, read from the first part (where layout software writes
	 * them). What the review page's PDF pane follows the selection by, when
	 * they agree with the PDF's page count (`pdfPageForBar`). */
	pageBreaks(): number[] {
		const part = this.doc.querySelector('score-partwise > part');
		if (!part) return [];
		const breaks: number[] = [];
		Array.from(part.querySelectorAll(':scope > measure')).forEach((measure, index) => {
			if (index > 0 && measure.querySelector(':scope > print[new-page="yes"]')) breaks.push(index);
		});
		return breaks;
	}

	/** The display name of a part (`<score-part><part-name>`), or `''` if none : 
	 * for the editor's labels, since a clef edit is per part + staff. */
	partName(partId: string): string {
		for (const sp of Array.from(
			this.doc.querySelectorAll('score-partwise > part-list > score-part')
		)) {
			if ((sp.getAttribute('id') ?? '') === partId) {
				return text(sp.querySelector(':scope > part-name'));
			}
		}
		return '';
	}

	/** How many staves a part declares: exposed so the editor's clef tool
	 * can name the staff ("Piano, staff 2") only when there is a choice. */
	staffCount(partId: string): number {
		const part = this.partById(partId);
		return part ? this.stavesCount(part) : 1;
	}

	/** Every staff of the score in document order: each part's staves
	 * 1..N in turn. This is the order a renderer that numbers staves
	 * globally (the engine's `Score.staves`) lays them out in. */
	staffSlots(): { partId: string; staff: number }[] {
		const slots: { partId: string; staff: number }[] = [];
		for (const part of Array.from(this.doc.querySelectorAll('score-partwise > part'))) {
			const partId = part.getAttribute('id') ?? '';
			const count = Math.max(1, this.stavesCount(part));
			for (let staff = 1; staff <= count; staff++) slots.push({ partId, staff });
		}
		return slots;
	}

	serialize(): string {
		return new XMLSerializer().serializeToString(this.doc);
	}

	/** A complete, standalone MusicXML document for saving or download.
	 * `serialize()` is the fast path a re-render uses and its output is fine
	 * to feed straight back to the score view, but what `XMLSerializer` keeps
	 * of the prolog differs by engine: jsdom drops the `<?xml?>` declaration
	 * (some engines the DOCTYPE too), while Chrome keeps the declaration. A
	 * file written to disk and handed to another program wants exactly one
	 * of each, so this drops any serialized declaration, writes its own, and
	 * adds a partwise DOCTYPE when the serialized prolog doesn't carry one. */
	exportMusicXml(): string {
		const body = this.serialize()
			.replace(/^﻿/, '')
			.trimStart()
			.replace(/^<\?xml\s[^?]*\?>\s*/, '');
		const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
		const doctype =
			'<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" ' +
			'"http://www.musicxml.org/dtds/partwise.dtd">';
		// The prolog is everything before the root element's start tag.
		const rootAt = body.search(/<[A-Za-z]/);
		const prolog = rootAt >= 0 ? body.slice(0, rootAt) : body;
		const parts = [declaration];
		if (!/<!DOCTYPE/i.test(prolog)) parts.push(doctype);
		parts.push(body);
		return parts.join('\n') + '\n';
	}

	/** Every `<note>` of the chord the given note belongs to, anchor first.
	 * A chord is a run of sibling `<note>`s where the second onward carry
	 * `<chord/>`; a lone note returns just itself. */
	private chordGroup(el: Element): Element[] {
		let anchor = el;
		if (el.querySelector(':scope > chord')) {
			for (let p = el.previousElementSibling; p; p = p.previousElementSibling) {
				if (p.tagName !== 'note') break;
				anchor = p;
				if (!p.querySelector(':scope > chord')) break;
			}
		}
		const group = [anchor];
		for (let n = anchor.nextElementSibling; n; n = n.nextElementSibling) {
			if (n.tagName !== 'note' || !n.querySelector(':scope > chord')) break;
			group.push(n);
		}
		return group;
	}

	/** The `<divisions>` in effect for `noteEl`'s measure: the last one
	 * declared in an `<attributes>` at or before it, scanning this part's
	 * measures from the top (divisions carry forward until changed). Kept
	 * separate from `reindex()`'s walk, which also has to track
	 * `<backup>`/`<forward>` for onsets this doesn't need. */
	private activeDivisionsFor(noteEl: Element): number {
		const part = noteEl.closest('part');
		const measure = noteEl.closest('measure');
		if (!part || !measure) return 1;
		const measures = Array.from(part.querySelectorAll(':scope > measure'));
		const target = measures.indexOf(measure);
		let divisions = 1;
		for (let i = 0; i <= target; i++) {
			const kids = Array.from(measures[i].children);
			for (const attr of kids) {
				if (attr.tagName !== 'attributes') continue;
				// In the note's own measure, a later <attributes> doesn't apply.
				if (i === target && kids.indexOf(attr) > kids.indexOf(noteEl)) break;
				const d = text(attr.querySelector(':scope > divisions'));
				if (d) divisions = Number(d);
			}
		}
		return divisions;
	}

	/** Rewrite `<type>` and rebuild the `<dot>` run for one `<note>`, keeping
	 * DTD child order: `... voice, type, dot*, accidental, ...`. */
	private setTypeAndDots(noteEl: Element, type: DurationType, dots: number): void {
		let typeEl = noteEl.querySelector(':scope > type');
		if (!typeEl) {
			typeEl = this.doc.createElement('type');
			const before =
				noteEl.querySelector(':scope > accidental') ??
				noteEl.querySelector(':scope > time-modification') ??
				noteEl.querySelector(':scope > stem') ??
				noteEl.querySelector(':scope > notehead') ??
				noteEl.querySelector(':scope > staff') ??
				noteEl.querySelector(':scope > beam') ??
				noteEl.querySelector(':scope > notations') ??
				noteEl.querySelector(':scope > lyric');
			if (before) noteEl.insertBefore(typeEl, before);
			else noteEl.appendChild(typeEl);
		}
		typeEl.textContent = type;
		for (const d of Array.from(noteEl.querySelectorAll(':scope > dot'))) d.remove();
		let after: Element = typeEl;
		for (let i = 0; i < dots; i++) {
			const dot = this.doc.createElement('dot');
			after.after(dot);
			after = dot;
		}
	}

	/** A fresh `<rest>` note of `duration` divisions in `voice`, mirroring
	 * the anchor's `<staff>` and carrying a best-fit `<type>` so it doesn't
	 * render as a whole-measure rest. Child order: rest, duration, voice,
	 * type, staff. */
	private buildRest(duration: number, voice: string, anchor: Element, divisions: number): Element {
		const note = this.doc.createElement('note');
		note.appendChild(this.doc.createElement('rest'));
		const dur = this.doc.createElement('duration');
		dur.textContent = String(duration);
		note.appendChild(dur);
		if (voice) {
			const v = this.doc.createElement('voice');
			v.textContent = voice;
			note.appendChild(v);
		}
		const type = this.durationToType(duration, divisions);
		if (type) {
			const t = this.doc.createElement('type');
			t.textContent = type;
			note.appendChild(t);
		}
		const staff = anchor.querySelector(':scope > staff');
		if (staff) {
			const s = this.doc.createElement('staff');
			s.textContent = staff.textContent;
			note.appendChild(s);
		}
		return note;
	}

	/** Resize an existing `<rest>` note by `deltaDivisions` (may be negative)
	 * and refresh its `<type>` so the glyph roughly matches the new length. */
	private resizeRest(restEl: Element, deltaDivisions: number, divisions: number): void {
		const durEl = restEl.querySelector(':scope > duration');
		if (!durEl) return;
		const next = Number(text(durEl)) + deltaDivisions;
		durEl.textContent = String(next);
		const type = this.durationToType(next, divisions);
		if (type) this.setTypeAndDots(restEl, type, 0);
		else restEl.querySelector(':scope > type')?.remove();
	}

	/** Largest plain `DurationType` that fits `duration` divisions, for
	 * labelling a rest. A compound length (a grown rest that is now a dotted
	 * value) just takes the next size down; the `<duration>` stays exact. */
	private durationToType(duration: number, divisions: number): DurationType | null {
		if (divisions <= 0) return null;
		const quarters = duration / divisions;
		if (quarters >= 4) return 'whole';
		if (quarters >= 2) return 'half';
		if (quarters >= 1) return 'quarter';
		if (quarters >= 0.5) return 'eighth';
		if (quarters > 0) return '16th';
		return null;
	}

	/** Replace `noteEl`'s `<accidental>` with one carrying `token`, placed in
	 * DTD child order: after the `<dot>` run / `<type>` / `<voice>` if any of
	 * those exist, otherwise before the first of the elements that follow
	 * `<accidental>` in a `<note>` (`<time-modification>`, `<stem>`, ...). */
	private setAccidentalElement(noteEl: Element, token: string): void {
		noteEl.querySelector(':scope > accidental')?.remove();
		const acc = this.doc.createElement('accidental');
		acc.textContent = token;
		const after =
			noteEl.querySelector(':scope > dot:last-of-type') ??
			noteEl.querySelector(':scope > type') ??
			noteEl.querySelector(':scope > voice');
		if (after) {
			after.after(acc);
			return;
		}
		const before =
			noteEl.querySelector(':scope > time-modification') ??
			noteEl.querySelector(':scope > stem') ??
			noteEl.querySelector(':scope > notehead') ??
			noteEl.querySelector(':scope > staff') ??
			noteEl.querySelector(':scope > beam') ??
			noteEl.querySelector(':scope > notations') ??
			noteEl.querySelector(':scope > lyric');
		if (before) noteEl.insertBefore(acc, before);
		else noteEl.appendChild(acc);
	}

	/** Find a `<measure>`'s `<attributes>`, or create one at the start of the
	 * measure (after a leading `<print>` and/or `<barline location="left">` if
	 * present, otherwise before the first child) and return it. Shared by
	 * `setKey` and `setClefRange`; a measure that already has `<attributes>` (the
	 * usual case for measure 0, with its divisions/key/time/clef) is mutated in
	 * place: no second `<attributes>` is ever added. */
	private findOrCreateAttributes(measure: Element): Element {
		return measure.querySelector(':scope > attributes') ?? this.createOpeningAttributes(measure);
	}

	/** A new, empty `<attributes>` at the start of `measure`, placed as
	 * `findOrCreateAttributes` places one. */
	private createOpeningAttributes(measure: Element): Element {
		const attributes = this.doc.createElement('attributes');
		let anchor: Element | null = null;
		for (const child of Array.from(measure.children)) {
			if (child.tagName === 'print') {
				anchor = child;
				continue;
			}
			if (child.tagName === 'barline' && child.getAttribute('location') === 'left') {
				anchor = child;
				continue;
			}
			break;
		}
		if (anchor) anchor.after(attributes);
		else measure.insertBefore(attributes, measure.firstChild);
		return attributes;
	}

	/** Insert `child` into `<attributes>` before the first existing sibling
	 * whose tag appears in `laterTags` (the elements that follow `child` in the
	 * `<attributes>` DTD content model), or append it when none are present. */
	private insertInAttributes(attributes: Element, child: Element, laterTags: string[]): void {
		for (const tag of laterTags) {
			const ref = attributes.querySelector(':scope > ' + tag);
			if (ref) {
				attributes.insertBefore(child, ref);
				return;
			}
		}
		attributes.appendChild(child);
	}

	/** The `<part>` with the given `id`, or `null`. Matched by iterating rather
	 * than a selector so an unusual id can't break an attribute selector. */
	private partById(partId: string): Element | null {
		for (const part of Array.from(this.doc.querySelectorAll('score-partwise > part'))) {
			if ((part.getAttribute('id') ?? '') === partId) return part;
		}
		return null;
	}

	/** How many staves `part` declares: the first `<attributes><staves>` value
	 * found scanning its measures top-down, or 1 when none is declared. Decides
	 * whether `setClefRange`/`clefAt` use and match the `<clef>` `number` attribute. */
	private stavesCount(part: Element): number {
		for (const measure of Array.from(part.querySelectorAll(':scope > measure'))) {
			for (const attr of Array.from(measure.querySelectorAll(':scope > attributes'))) {
				const raw = text(attr.querySelector(':scope > staves'));
				if (raw) return Number(raw);
			}
		}
		return 1;
	}

	/** `{ divisions, beats, beatType }` in effect at the part's measure at
	 * `measureIndex`: the last `<divisions>` and `<time>` declared in an
	 * `<attributes>` at or before it. Reads measure 0 when `measureIndex`
	 * is negative (an insert-at-start bar takes the piece's initial meter).
	 * Defaults 1 / 4 / 4 when nothing is declared. */
	private prevailingMeterAt(
		part: Element,
		measureIndex: number
	): { divisions: number; beats: number; beatType: number } {
		let divisions = 1;
		let beats = 4;
		let beatType = 4;
		const measures = Array.from(part.querySelectorAll(':scope > measure'));
		if (measures.length === 0) return { divisions, beats, beatType };
		const upto = Math.max(0, Math.min(measureIndex, measures.length - 1));
		for (let i = 0; i <= upto; i++) {
			for (const attr of Array.from(measures[i].querySelectorAll(':scope > attributes'))) {
				const d = text(attr.querySelector(':scope > divisions'));
				if (d) divisions = Number(d);
				const time = attr.querySelector(':scope > time');
				if (time) {
					const b = text(time.querySelector(':scope > beats'));
					const bt = text(time.querySelector(':scope > beat-type'));
					if (b) beats = Number(b);
					if (bt) beatType = Number(bt);
				}
			}
		}
		return { divisions, beats, beatType };
	}

	/** A `<measure>` holding one full-measure rest per staff (a `<backup>`
	 * separates staves), each rest's `<duration>` a whole bar at `meter`.
	 * `number` is a placeholder: `renumberMeasures` fixes it. */
	private buildEmptyMeasure(
		meter: { divisions: number; beats: number; beatType: number },
		staffCount: number
	): Element {
		const measure = this.doc.createElement('measure');
		measure.setAttribute('number', '0');
		const barDuration = Math.max(
			1,
			Math.round((meter.divisions * 4 * meter.beats) / meter.beatType)
		);
		const staves = Math.max(1, staffCount);
		for (let staff = 1; staff <= staves; staff++) {
			if (staff > 1) {
				const backup = this.doc.createElement('backup');
				const d = this.doc.createElement('duration');
				d.textContent = String(barDuration);
				backup.appendChild(d);
				measure.appendChild(backup);
			}
			const note = this.doc.createElement('note');
			const rest = this.doc.createElement('rest');
			rest.setAttribute('measure', 'yes');
			note.appendChild(rest);
			const dur = this.doc.createElement('duration');
			dur.textContent = String(barDuration);
			note.appendChild(dur);
			const voice = this.doc.createElement('voice');
			voice.textContent = String(staff);
			note.appendChild(voice);
			if (staves > 1) {
				const s = this.doc.createElement('staff');
				s.textContent = String(staff);
				note.appendChild(s);
			}
			measure.appendChild(note);
		}
		return measure;
	}

	/** The `<attributes>` children a bar's deletion carries forward, in DTD
	 * order (`divisions?, key*, time*, staves?, part-symbol?, instruments?,
	 * clef*, staff-details*, transpose*`). Display-only children
	 * (`measure-style`, `directive`, ...) are left to go with their bar. */
	private static readonly CARRIED_ATTRIBUTES = [
		'divisions',
		'key',
		'time',
		'staves',
		'part-symbol',
		'instruments',
		'clef',
		'staff-details',
		'transpose'
	];

	/** What an `<attributes>` child sets, as a key two children share only
	 * when the later one overrides the earlier: the tag plus its `number`
	 * (the staff, for a clef: numbered, or by position among the unnumbered
	 * clefs of its `<attributes>`, the `clefForStaffIn` rule). */
	private attributeSlot(child: Element): string {
		const tag = child.tagName;
		if (tag === 'clef') {
			const n = child.getAttribute('number');
			if (n != null && n !== '') return `clef|${Number(n)}`;
			const parent = child.parentElement;
			const unnumbered = parent
				? Array.from(parent.querySelectorAll(':scope > clef')).filter((c) => {
						const cn = c.getAttribute('number');
						return cn == null || cn === '';
					})
				: [child];
			return `clef|${unnumbered.indexOf(child) + 1}`;
		}
		return `${tag}|${child.getAttribute('number') ?? ''}`;
	}

	/** The `<attributes>` elements a measure opens with: those before its
	 * first `<note>`/`<backup>`/`<forward>`. A later one is a mid-bar change. */
	private openingAttributes(measure: Element): Element[] {
		const found: Element[] = [];
		for (const child of Array.from(measure.children)) {
			const tag = child.tagName;
			if (tag === 'note' || tag === 'backup' || tag === 'forward') break;
			if (tag === 'attributes') found.push(child);
		}
		return found;
	}

	/** `insertMeasures(-1, ...)`: move the old first bar's opening `<print>`
	 * and `<attributes>` to the front of the new first bar, in their order. */
	private moveOpening(from: Element, to: Element): void {
		const moving: Element[] = [];
		for (const child of Array.from(from.children)) {
			const tag = child.tagName;
			if (tag === 'note' || tag === 'backup' || tag === 'forward') break;
			if (tag === 'attributes' || tag === 'print') moving.push(child);
		}
		let anchor: Element | null = null;
		for (const el of moving) {
			if (anchor) anchor.after(el);
			else to.insertBefore(el, to.firstChild);
			anchor = el;
		}
	}

	/** Before `removed` (consecutive bars of `part`) go: put whatever they
	 * set into `next`, the bar after them, unless `next` opens with its own
	 * value for it. Clefs keep their staff (numbered on a multi-staff part).
	 * Also moves a page or system break: `next` gets the removed bars'
	 * `new-page`/`new-system`, and their first `<print>` (page layout and
	 * all) when it has none of its own. And the tempo: the last `<sound
	 * tempo>` the removed bars set (in a `<direction>` or bare) goes to the
	 * start of `next` unless `next` sets its own there. Only the tempo
	 * moves: dynamics, words and every other direction stay with their bar. */
	private carryForward(part: Element, removed: Element[], next: Element): void {
		this.carryTempo(removed, next);
		const carried = new Map<string, Element>();
		for (const measure of removed) {
			for (const attr of Array.from(measure.querySelectorAll(':scope > attributes'))) {
				for (const child of Array.from(attr.children)) {
					if (!EditableScore.CARRIED_ATTRIBUTES.includes(child.tagName)) continue;
					const slot = this.attributeSlot(child);
					// Re-inserting keeps the map in the order slots were last set.
					carried.delete(slot);
					carried.set(slot, child);
				}
			}
		}
		if (carried.size > 0) {
			const opening = this.openingAttributes(next);
			const present = new Set<string>();
			for (const attr of opening) {
				for (const child of Array.from(attr.children)) present.add(this.attributeSlot(child));
			}
			const missing = [...carried].filter(([slot]) => !present.has(slot));
			if (missing.length > 0) {
				const target = opening[0] ?? this.createOpeningAttributes(next);
				const multiStaff = this.stavesCount(part) > 1;
				const order = EditableScore.CARRIED_ATTRIBUTES;
				// DTD order first, then the order they were set in.
				missing.sort(([, a], [, b]) => order.indexOf(a.tagName) - order.indexOf(b.tagName));
				for (const [slot, source] of missing) {
					const copy = source.cloneNode(true) as Element;
					if (copy.tagName === 'clef' && multiStaff) copy.setAttribute('number', slot.split('|')[1]);
					this.insertInAttributes(target, copy, order.slice(order.indexOf(copy.tagName) + 1));
				}
			}
		}

		const prints = removed
			.map((m) => m.querySelector(':scope > print'))
			.filter((p): p is Element => p !== null);
		if (prints.length === 0) return;
		let print = next.querySelector(':scope > print');
		if (!print) {
			print = prints[0].cloneNode(true) as Element;
			next.insertBefore(print, next.firstChild);
		}
		for (const flag of ['new-page', 'new-system']) {
			if (prints.some((p) => p.getAttribute(flag) === 'yes')) print.setAttribute(flag, 'yes');
		}
	}

	/** `carryForward`'s tempo half. The carried tempo is written as a
	 * `<direction>` (what the app's parser and most readers look for) after
	 * `next`'s opening `<print>`/`<attributes>`, keeping a `<metronome>` mark
	 * that came with it and otherwise an empty `<words/>`, since a direction
	 * needs a direction-type. */
	private carryTempo(removed: Element[], next: Element): void {
		let tempo: string | null = null;
		let metronome: Element | null = null;
		for (const measure of removed) {
			for (const sound of Array.from(
				measure.querySelectorAll(':scope > sound[tempo], :scope > direction > sound[tempo]')
			)) {
				tempo = sound.getAttribute('tempo');
				const direction = sound.parentElement?.tagName === 'direction' ? sound.parentElement : null;
				metronome = direction?.querySelector(':scope > direction-type > metronome') ?? null;
			}
		}
		if (!tempo) return;
		let anchor: Element | null = null;
		for (const child of Array.from(next.children)) {
			const tag = child.tagName;
			if (tag === 'note' || tag === 'backup' || tag === 'forward') break;
			if (tag === 'sound' ? child.hasAttribute('tempo') : child.querySelector(':scope > sound[tempo]')) return;
			if (tag === 'print' || tag === 'attributes') anchor = child;
		}
		const direction = this.doc.createElement('direction');
		direction.setAttribute('placement', 'above');
		const type = this.doc.createElement('direction-type');
		type.appendChild(metronome ? (metronome.cloneNode(true) as Element) : this.doc.createElement('words'));
		direction.appendChild(type);
		const sound = this.doc.createElement('sound');
		sound.setAttribute('tempo', tempo);
		direction.appendChild(sound);
		if (anchor) anchor.after(direction);
		else next.insertBefore(direction, next.firstChild);
	}

	/** Deleting the final bars: the last removed bar's right barline (a final
	 * double bar, a backward repeat) moves onto `last`, the new final bar,
	 * unless `last` has a right barline of its own. */
	private moveClosingBarline(removedLast: Element, last: Element): void {
		// A barline with no `location` is a right one (the MusicXML default).
		const right = ':scope > barline[location="right"], :scope > barline:not([location])';
		const closing = removedLast.querySelector(right);
		if (!closing || last.querySelector(right)) return;
		last.appendChild(closing);
	}

	/** Strips the half of every tie that crossed into deleted bars: in the
	 * bar before them (`'start'`), a tie start this bar never stops; in the
	 * bar after (`'stop'`), a tie stop this bar never started. Both the
	 * `<tie>` (sound) and the `<notations><tied>` (drawing) go. Notes are
	 * matched by staff, voice and pitch, walked in document order, so two
	 * voices holding the same pitch on one staff keep their own ties. */
	private dropDanglingTies(measure: Element, dangling: 'start' | 'stop'): void {
		const tieTypes = (note: Element): Set<string> => {
			const types = new Set<string>();
			for (const el of Array.from(note.querySelectorAll(':scope > tie, :scope > notations > tied'))) {
				const type = el.getAttribute('type');
				if (type) types.add(type);
			}
			return types;
		};
		const keyOf = (note: Element): string | null => {
			const pitch = pitchOf(note);
			if (!pitch) return null;
			const staff = text(note.querySelector(':scope > staff')) || '1';
			const voice = text(note.querySelector(':scope > voice')) || '1';
			return `${staff}|${voice}|${toMidi(pitch)}`;
		};
		const strip = (note: Element, type: string): void => {
			for (const el of Array.from(note.querySelectorAll(':scope > tie, :scope > notations > tied'))) {
				if (el.getAttribute('type') !== type) continue;
				const parent = el.parentElement;
				el.remove();
				if (parent?.tagName === 'notations' && parent.children.length === 0) parent.remove();
			}
		};

		const open = new Map<string, Element[]>();
		for (const note of Array.from(measure.querySelectorAll(':scope > note'))) {
			const key = keyOf(note);
			if (!key) continue;
			const types = tieTypes(note);
			if (types.has('stop')) {
				const starts = open.get(key);
				if (starts?.length) starts.pop();
				else if (dangling === 'stop') strip(note, 'stop');
			}
			if (types.has('start')) {
				const starts = open.get(key) ?? [];
				starts.push(note);
				open.set(key, starts);
			}
		}
		if (dangling === 'start') {
			for (const starts of open.values()) for (const note of starts) strip(note, 'start');
		}
	}

	/** The spanners `spannerPairs` pairs up: for each element, where it sits
	 * under its owner (a `<note>`, `<direction>` or `<barline>`) and which
	 * `type` values open and close it. Anything else (`continue`, a pedal
	 * `change`) is neither and stays put. */
	private static readonly SPANNERS: ReadonlyArray<{
		selector: string;
		owner: 'note' | 'direction' | 'barline';
		starts: readonly string[];
		stops: readonly string[];
	}> = [
		{ selector: ':scope > notations > slur', owner: 'note', starts: ['start'], stops: ['stop'] },
		{ selector: ':scope > notations > tuplet', owner: 'note', starts: ['start'], stops: ['stop'] },
		{ selector: ':scope > notations > glissando', owner: 'note', starts: ['start'], stops: ['stop'] },
		{ selector: ':scope > notations > slide', owner: 'note', starts: ['start'], stops: ['stop'] },
		{ selector: ':scope > notations > ornaments > wavy-line', owner: 'note', starts: ['start'], stops: ['stop'] },
		{ selector: ':scope > notations > technical > hammer-on', owner: 'note', starts: ['start'], stops: ['stop'] },
		{ selector: ':scope > notations > technical > pull-off', owner: 'note', starts: ['start'], stops: ['stop'] },
		{
			selector: ':scope > direction-type > wedge',
			owner: 'direction',
			starts: ['crescendo', 'diminuendo'],
			stops: ['stop']
		},
		{ selector: ':scope > direction-type > dashes', owner: 'direction', starts: ['start'], stops: ['stop'] },
		{ selector: ':scope > direction-type > bracket', owner: 'direction', starts: ['start'], stops: ['stop'] },
		{ selector: ':scope > direction-type > octave-shift', owner: 'direction', starts: ['up', 'down'], stops: ['stop'] },
		{
			selector: ':scope > direction-type > pedal',
			owner: 'direction',
			starts: ['start', 'sostenuto', 'resume'],
			stops: ['stop', 'discontinue']
		},
		{ selector: ':scope > ending', owner: 'barline', starts: ['start'], stops: ['stop', 'discontinue'] }
	];

	/** Every spanner of `part` matched start to stop, in document order,
	 * before a delete touches it, so `dropOrphanedSpanners` can tell which
	 * surviving end lost its partner. A stop closes the latest open start of
	 * the same kind and `number` (default 1), on the same voice for a note's
	 * spanners and the same staff for a direction's; volta endings pair by
	 * kind alone. Unmatched ends (already dangling in the file) are left out,
	 * so a delete never touches spanners it did not break. */
	private spannerPairs(part: Element): Array<{ start: Element; stop: Element }> {
		const pairs: Array<{ start: Element; stop: Element }> = [];
		const open = new Map<string, Element[]>();
		for (const owner of Array.from(
			part.querySelectorAll(':scope > measure > note, :scope > measure > direction, :scope > measure > barline')
		)) {
			const scope =
				owner.tagName === 'note'
					? text(owner.querySelector(':scope > voice')) || '1'
					: owner.tagName === 'direction'
						? text(owner.querySelector(':scope > staff')) || '1'
						: '';
			for (const kind of EditableScore.SPANNERS) {
				if (kind.owner !== owner.tagName) continue;
				for (const el of Array.from(owner.querySelectorAll(kind.selector))) {
					const type = el.getAttribute('type') ?? '';
					const key =
						kind.owner === 'barline' ? el.tagName : `${el.tagName}|${el.getAttribute('number') || '1'}|${scope}`;
					if (kind.stops.includes(type)) {
						const start = open.get(key)?.pop();
						if (start) pairs.push({ start, stop: el });
					}
					if (kind.starts.includes(type)) {
						const stack = open.get(key) ?? [];
						stack.push(el);
						open.set(key, stack);
					}
				}
			}
		}
		return pairs;
	}

	/** After a delete: every spanner pair (`spannerPairs`, taken before it)
	 * with one end inside the removed bars and one outside loses the one
	 * outside, so nothing is left pointing into bars that are gone. A volta
	 * ending is reconnected instead: a cut stop is restated on `before`'s
	 * right barline, a cut start on `after`'s left one. An end moved out of
	 * the removed bars (`moveClosingBarline`) counts as surviving. */
	private dropOrphanedSpanners(
		pairs: Array<{ start: Element; stop: Element }>,
		before: Element | null,
		after: Element | null
	): void {
		for (const { start, stop } of pairs) {
			const startGone = !start.closest('part');
			const stopGone = !stop.closest('part');
			if (startGone === stopGone) continue;
			if (start.tagName === 'ending') {
				if (stopGone && before) {
					this.addEnding(this.barlineOf(before, 'right'), stop.cloneNode(true) as Element);
					continue;
				}
				if (startGone && after) {
					this.addEnding(this.barlineOf(after, 'left'), start.cloneNode(true) as Element);
					continue;
				}
			}
			this.removeSpannerEnd(startGone ? stop : start);
		}
	}

	/** Remove one spanner end, then whatever that leaves empty: an
	 * `<ornaments>`/`<technical>`/`<notations>` on a note, a `<direction>`
	 * with no `<direction-type>` left (a direction needs one, so one that
	 * also carries a `<sound>` keeps an empty `<words/>`), a `<barline>`
	 * with nothing in it. */
	private removeSpannerEnd(el: Element): void {
		let parent: Element | null = el.parentElement;
		el.remove();
		while (parent && parent.children.length === 0) {
			const tag = parent.tagName;
			if (tag === 'ornaments' || tag === 'technical' || tag === 'notations' || tag === 'barline') {
				const up: Element | null = parent.parentElement;
				parent.remove();
				parent = up;
				continue;
			}
			if (tag === 'direction-type') {
				const direction = parent.parentElement;
				parent.remove();
				if (direction && !direction.querySelector(':scope > direction-type')) {
					if (direction.querySelector(':scope > sound')) {
						const type = this.doc.createElement('direction-type');
						type.appendChild(this.doc.createElement('words'));
						direction.insertBefore(type, direction.firstChild);
					} else direction.remove();
				}
			}
			break;
		}
	}

	/** `measure`'s left or right `<barline>`, created when it has none: a
	 * left one after a leading `<print>`, a right one at the end. A barline
	 * with no `location` is a right one. */
	private barlineOf(measure: Element, location: 'left' | 'right'): Element {
		const existing =
			location === 'left'
				? measure.querySelector(':scope > barline[location="left"]')
				: measure.querySelector(':scope > barline[location="right"], :scope > barline:not([location])');
		if (existing) return existing;
		const barline = this.doc.createElement('barline');
		barline.setAttribute('location', location);
		if (location === 'right') {
			measure.appendChild(barline);
			return barline;
		}
		const print = measure.firstElementChild?.tagName === 'print' ? measure.firstElementChild : null;
		if (print) print.after(barline);
		else measure.insertBefore(barline, measure.firstChild);
		return barline;
	}

	/** Put `ending` into `barline` in DTD order (`..., fermata*, ending?,
	 * repeat?`), replacing an ending it already has. */
	private addEnding(barline: Element, ending: Element): void {
		barline.querySelector(':scope > ending')?.remove();
		const repeat = barline.querySelector(':scope > repeat');
		if (repeat) barline.insertBefore(ending, repeat);
		else barline.appendChild(ending);
	}

	/** Re-sequence `<measure number>` in each part after a structural edit,
	 * counting up from `starts` (the part's first full bar's number before
	 * the edit, `countStarts`): 1..N for most scores, 37.. for an excerpt
	 * that opens at bar 37. Bars marked `implicit="yes"` are not counted:
	 * a pickup keeps its label, and one mid-piece takes the number of the
	 * bar it continues (its own suffix kept), so the printed numbers the
	 * page shows and the user types (`printedMeasureNumber`) keep counting
	 * full bars. Numbers are per-part, but a B16-merged score
	 * shares the count across parts so they line up. */
	private renumberMeasures(starts: Map<Element, number>): void {
		for (const part of Array.from(this.doc.querySelectorAll('score-partwise > part'))) {
			const measures = Array.from(part.querySelectorAll(':scope > measure'));
			let n = starts.get(part) ?? 1;
			let previous: number | null = null;
			for (const measure of measures) {
				if (measure.getAttribute('implicit') === 'yes') {
					// A pickup (no counted bar before it) keeps its own label: 0,
					// or the bar before an excerpt's first.
					if (previous === null) continue;
					// A mid-piece uncounted bar (the second half of a bar split at
					// a repeat or a system break) shares the number of the bar it
					// continues: "12a" after bar 12 follows it to "13a". A label
					// with no leading number ("X1", MuseScore's) stays as it is.
					const label = (measure.getAttribute('number') ?? '').trim();
					const digits = /^\d+/.exec(label);
					if (digits) measure.setAttribute('number', String(previous) + label.slice(digits[0].length));
					continue;
				}
				measure.setAttribute('number', String(n));
				previous = n;
				n++;
			}
		}
	}

	/** Each part's first full bar's number (the first bar not marked
	 * `implicit="yes"`, by its leading digits), read before a structural
	 * edit so `renumberMeasures` keeps an excerpt that opens at bar 37
	 * counting from 37. 1 when the bar has no number to read. */
	private countStarts(): Map<Element, number> {
		const starts = new Map<Element, number>();
		for (const part of Array.from(this.doc.querySelectorAll('score-partwise > part'))) {
			const first = Array.from(part.querySelectorAll(':scope > measure')).find(
				(m) => m.getAttribute('implicit') !== 'yes'
			);
			const digits = /^\d+/.exec((first?.getAttribute('number') ?? '').trim());
			starts.set(part, digits ? Number(digits[0]) : 1);
		}
		return starts;
	}

	private setChild(parent: Element, tag: string, value: string, insertBeforeTag?: string): void {
		let child = parent.querySelector(':scope > ' + tag);
		if (!child) {
			child = this.doc.createElement(tag);
			const before = insertBeforeTag ? parent.querySelector(':scope > ' + insertBeforeTag) : null;
			if (before) parent.insertBefore(child, before);
			else parent.appendChild(child);
		}
		child.textContent = value;
	}
}
