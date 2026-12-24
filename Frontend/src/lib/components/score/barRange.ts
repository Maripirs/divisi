// The two-tap bar range picker the review page uses twice: the AI edit
// form's "from bar / to bar" and the clef tool's range. Bars here are the
// numbers printed on the score (what the reader sees, and what the AI edit
// request sends); `measureIndexForNumber` turns one into the 0-based measure
// index the editing model counts in.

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
