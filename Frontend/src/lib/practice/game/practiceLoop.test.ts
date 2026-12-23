import { describe, expect, it } from 'vitest';
import type { Grade, JudgedNote } from './gameScore';
import { barAt, fitLoop, LOOP_BARS, loopSpan, suggestLoop } from './practiceLoop';

// Ten bars of 4/4 with two half notes each; bars 5 and 6 (indexes) are rests.
const bars = Array.from({ length: 10 }, (_, i) => i);
const steps = bars.filter((bar) => bar !== 5 && bar !== 6).flatMap((bar) => [{ wholes: bar }, { wholes: bar + 0.5 }]);
const sung = (bad: Record<number, Grade>) =>
	new Map<number, JudgedNote>(steps.map((_, i) => [i, { grade: bad[i] ?? 'good', hint: null }]));

describe('practice loop', () => {
	it('finds the bar at a moment and the span of a range', () => {
		expect(barAt(bars, -0.5)).toBe(0);
		expect(barAt(bars, 3)).toBe(3);
		expect(barAt(bars, 3.9)).toBe(3);
		expect(loopSpan(bars, { from: 2, to: 3 })).toEqual({ from: 2, to: 4 });
		expect(loopSpan(bars, { from: 8, to: 9 })).toEqual({ from: 8, to: Infinity });
	});

	it('suggests nothing when nothing was missed', () => {
		expect(suggestLoop(bars, steps, new Map())).toBeNull();
		expect(suggestLoop(bars, steps, sung({ 2: 'close' }))).toBeNull();
		const silent = new Map<number, JudgedNote>(steps.map((_, i) => [i, { grade: 'miss', hint: 'silent' }]));
		expect(suggestLoop(bars, steps, silent)).toBeNull();
	});

	it('gives a single bad bar a bar of run-up', () => {
		expect(suggestLoop(bars, steps, sung({ 6: 'miss' }))).toEqual({ from: 2, to: 3 });
		expect(suggestLoop(bars, steps, sung({ 0: 'miss' }))).toEqual({ from: 0, to: 0 });
	});

	it('picks the worst stretch, short, over a stray miss', () => {
		const range = suggestLoop(bars, steps, sung({ 0: 'miss', 5: 'miss', 6: 'miss', 7: 'miss', 9: 'miss' }))!;
		expect(range).toEqual({ from: 2, to: 4 });
		const all = suggestLoop(bars, steps, sung(Object.fromEntries(steps.map((_, i) => [i, 'miss' as const]))))!;
		expect(all.to - all.from + 1).toBe(LOOP_BARS);
	});

	it('orders the ends and never leaves a loop without notes', () => {
		expect(fitLoop(bars, steps, { from: 3, to: 1 })).toEqual({ from: 1, to: 3 });
		expect(fitLoop(bars, steps, { from: 5, to: 6 })).toEqual({ from: 5, to: 7 });
		expect(fitLoop(bars, steps.slice(0, 2), { from: 5, to: 6 })).toEqual({ from: 0, to: 9 });
		expect(fitLoop(bars, [], { from: 5, to: 6 })).toBeNull();
	});
});
