// The practice loop: a few bars sung round and round. Picks the bars worth
// looping from what was missed, and keeps a chosen range singable. Pure.

import type { Grade, JudgedNote } from './gameScore';

/** Bars by index, both ends included. */
export interface BarRange {
	readonly from: number;
	readonly to: number;
}

interface Onset {
	readonly wholes: number;
}

/** Most bars a suggested loop holds, and the length of a loop started at the
 * playhead. */
export const LOOP_BARS = 4;

const TROUBLE: Record<Grade, number> = { perfect: 0, good: 0, close: 0.4, miss: 1, skip: 0 };
/** What an extra bar has to be worth, so a loop stays as short as it can. */
const BAR_COST = 0.5;

/** The bar holding `wholes`. */
export function barAt(barStarts: readonly number[], wholes: number): number {
	let bar = 0;
	while (bar + 1 < barStarts.length && barStarts[bar + 1] <= wholes + 1e-6) bar++;
	return bar;
}

/** The range in whole notes, end excluded. */
export function loopSpan(barStarts: readonly number[], range: BarRange): { from: number; to: number } {
	return { from: barStarts[range.from] ?? 0, to: barStarts[range.to + 1] ?? Infinity };
}

/** Puts the ends in order and widens the range (forwards, then backwards)
 * until it has a note to sing. Null when the part has none at all. */
export function fitLoop(barStarts: readonly number[], steps: readonly Onset[], range: BarRange): BarRange | null {
	const last = barStarts.length - 1;
	const clamp = (bar: number) => Math.max(0, Math.min(last, bar));
	let from = clamp(Math.min(range.from, range.to));
	let to = clamp(Math.max(range.from, range.to));
	const bars = steps.map((step) => barAt(barStarts, step.wholes));
	if (bars.length === 0) return null;
	while (!bars.some((bar) => bar >= from && bar <= to)) {
		if (to < last) to++;
		else from--;
	}
	return { from, to };
}

/** The short stretch of bars with the most trouble in it, or null when
 * nothing was missed. */
export function suggestLoop(
	barStarts: readonly number[],
	steps: readonly Onset[],
	notes: ReadonlyMap<number, JudgedNote>
): BarRange | null {
	const trouble = new Array<number>(barStarts.length).fill(0);
	// With nothing sung at all, the misses say nothing about the bars.
	if (![...notes.values()].some((note) => note.grade !== 'skip' && note.hint !== 'silent')) return null;
	let missed = false;
	for (const [step, { grade }] of notes) {
		if (!steps[step]) continue;
		trouble[barAt(barStarts, steps[step].wholes)] += TROUBLE[grade];
		missed ||= grade === 'miss';
	}
	if (!missed) return null;
	let best: BarRange | null = null;
	let most = -Infinity;
	for (let from = 0; from < trouble.length; from++) {
		let sum = 0;
		for (let to = from; to < Math.min(trouble.length, from + LOOP_BARS); to++) {
			sum += trouble[to] - BAR_COST;
			if (sum > most + 1e-9) {
				most = sum;
				best = { from, to };
			}
		}
	}
	// A bar on its own leaves no run-up: start one earlier.
	if (best && best.from === best.to && best.from > 0) best = { from: best.from - 1, to: best.to };
	return best && fitLoop(barStarts, steps, best);
}
