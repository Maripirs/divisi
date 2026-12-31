/** Keeps the cleanup report's low-confidence systems on their bars while
 * Review & edit inserts and deletes bars. The report names a system's bars
 * by the measure labels of the score the page loaded; `anchorSystem` turns
 * those into that score's 0-based measure indices once, a `BarTrail`
 * follows every loaded bar through the bar edits since, and `spanNow` says
 * where a system's bars are at the moment of the tap. Pure (bar math on
 * plain arrays), apart from `measureLabels`'s XML read. */

/** Where each bar of the loaded score is now: `trail[i]` is the current
 * 0-based index of loaded bar `i`, or null once it was deleted. */
export type BarTrail = readonly (number | null)[];

/** A system's bars in the loaded score, 0-based and inclusive. */
export interface LoadedSpan {
	first: number;
	last: number;
}

/** The `number` of every measure of the score's first part, in order: the
 * labels the cleanup report names bars by. Empty for text that isn't a
 * partwise score. */
export function measureLabels(xml: string): string[] {
	const doc = new DOMParser().parseFromString(xml, 'application/xml');
	const part = doc.querySelector('score-partwise > part');
	if (!part) return [];
	return Array.from(part.querySelectorAll(':scope > measure'), (m) => (m.getAttribute('number') ?? '').trim());
}

/** The loaded bars a system runs over: the first measure labelled
 * `firstLabel`, through the first one labelled `lastLabel` from there on
 * (just the first bar when that label is missing). Null when the score has
 * no `firstLabel` bar. */
export function anchorSystem(labels: readonly string[], firstLabel: string, lastLabel: string): LoadedSpan | null {
	const first = labels.indexOf(firstLabel);
	if (first < 0) return null;
	const last = labels.indexOf(lastLabel, first);
	return { first, last: last < 0 ? first : last };
}

/** The trail of a score with `count` bars and no bar edits yet. */
export function startTrail(count: number): BarTrail {
	return Array.from({ length: Math.max(0, count) }, (_, i) => i);
}

/** After inserting `count` bars so that the first new one sits at index `at`. */
export function trailInsert(trail: BarTrail, at: number, count: number): BarTrail {
	return trail.map((i) => (i !== null && i >= at ? i + count : i));
}

/** After deleting bars `start` to `end` (current indices, inclusive). */
export function trailDelete(trail: BarTrail, start: number, end: number): BarTrail {
	const removed = end - start + 1;
	return trail.map((i) => (i === null || (i >= start && i <= end) ? null : i > end ? i - removed : i));
}

/** Where a system's bars are now: from its first surviving bar to its last,
 * so bars inserted inside it come along. Null once every one of its bars is
 * deleted. A null trail means no bar edits, the loaded indices as they are. */
export function spanNow(trail: BarTrail | null, span: LoadedSpan): { start: number; end: number } | null {
	if (!trail) return { start: span.first, end: span.last };
	let start: number | null = null;
	let end: number | null = null;
	for (let i = span.first; i <= span.last; i++) {
		const now = trail[i];
		if (now === null || now === undefined) continue;
		start = start === null ? now : Math.min(start, now);
		end = end === null ? now : Math.max(end, now);
	}
	return start === null || end === null ? null : { start, end };
}
