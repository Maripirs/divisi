// The two-tap bar range picker the review page uses twice: the AI edit
// form's "from bar / to bar" and the clef tool's range. Bars here are the
// numbers printed on the score (what the reader sees, and what the AI edit
// request sends); `measureIndexForNumber` turns one into the 0-based measure
// index the editing model counts in. Bars mode's selection (`BarSelection`,
// further down) is the other way round: it holds 0-based indices, since
// every bar tool acts on the model, and the page prints numbers for it.

import { printedMeasureNumber } from './engineAdapter';

export interface BarSpan {
	start: number | null;
	end: number | null;
}

/** The range after a tap on bar `tapped`. The first tap after an empty or
 * completed range starts a new one (start set, end cleared); the next tap
 * ends it, swapping the two if it landed before the start, so the bars can
 * be tapped in either order. */
export function nextBarRange(current: BarSpan, tapped: number): BarSpan {
	const { start, end } = current;
	if (start === null || end !== null) return { start: tapped, end: null };
	if (tapped < start) return { start: tapped, end: start };
	return { start, end: tapped };
}

/** The slice of an engine measure this needs (`Score.measures`). */
export interface NumberedMeasure {
	readonly index: number;
	readonly number?: string;
}

/** The printed number of the measure at `index`, falling back to `index + 1`
 * when the score has no such measure or it carries no usable number. */
export function measureNumberAt(measures: readonly NumberedMeasure[], index: number): number {
	const measure = measures[index];
	return measure ? printedMeasureNumber(measure) : index + 1;
}

/** The 0-based index of the first measure printed as bar `n`; failing that,
 * `n - 1` (a score with no numbers, or a typed bar past the numbered ones),
 * clamped to the score. */
export function measureIndexForNumber(measures: readonly NumberedMeasure[], n: number): number {
	const found = measures.findIndex((m) => printedMeasureNumber(m) === n);
	if (found >= 0) return found;
	return Math.max(0, Math.min(n - 1, measures.length - 1));
}

/** The review editor's Bars mode selection, in the model's 0-based measure
 * indices (not printed numbers): the bar tapped first, the far end (equal
 * to `anchor` for a single bar), and whether the range was extended (a
 * finished range: the next plain tap starts over). */
export interface BarSelection {
	anchor: number;
	end: number;
	extended: boolean;
}

/** The selection after a tap on bar `tapped` (0-based). The first tap
 * selects one bar; a second tap on another bar extends to it, either
 * direction; the tap after that starts over. `extend` (Shift+tap) always
 * stretches from the anchor. */
export function nextBarSelection(
	current: BarSelection | null,
	tapped: number,
	extend = false
): BarSelection {
	if (current && (extend || (!current.extended && tapped !== current.anchor))) {
		return { anchor: current.anchor, end: tapped, extended: tapped !== current.anchor };
	}
	if (current && !current.extended && tapped === current.anchor) return current;
	return { anchor: tapped, end: tapped, extended: false };
}

/** `selection` as an ordered `start..end`, inclusive. */
export function barSpan(selection: BarSelection): { start: number; end: number } {
	return { start: Math.min(selection.anchor, selection.end), end: Math.max(selection.anchor, selection.end) };
}

/** Left/Right in Bars mode: `extend` (Shift) moves the far end, otherwise
 * the selection collapses to the one bar past its edge in `direction`.
 * Clamped to `barCount` bars. */
export function stepBarSelection(
	selection: BarSelection,
	direction: 1 | -1,
	extend: boolean,
	barCount: number
): BarSelection {
	const clamp = (i: number) => Math.max(0, Math.min(barCount - 1, i));
	if (extend) {
		const end = clamp(selection.end + direction);
		return { anchor: selection.anchor, end, extended: end !== selection.anchor };
	}
	const { start, end } = barSpan(selection);
	const bar = clamp((direction < 0 ? start : end) + direction);
	return { anchor: bar, end: bar, extended: false };
}

/** `selection` kept inside a score of `barCount` bars (after an undo or a
 * reload shrank it): both ends clamped, and no longer `extended` once they
 * meet. `null` for a score with no bars. */
export function clampBarSelection(selection: BarSelection, barCount: number): BarSelection | null {
	if (barCount < 1) return null;
	const clamp = (i: number) => Math.max(0, Math.min(barCount - 1, i));
	const anchor = clamp(selection.anchor);
	const end = clamp(selection.end);
	return { anchor, end, extended: selection.extended && anchor !== end };
}

/** The selection a bar tool leaves behind (the bars it inserted, the bar
 * after a delete): `start..end`, a finished range when it spans more than
 * one bar, clamped to `barCount`. */
export function barSelectionFor(start: number, end: number, barCount: number): BarSelection | null {
	return clampBarSelection({ anchor: start, end, extended: start !== end }, barCount);
}
