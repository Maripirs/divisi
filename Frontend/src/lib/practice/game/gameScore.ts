// The sing game's points, streaks and stars, from the scorer's verdicts.
// Pure: a list of judged notes in, totals out. Totals are always recomputed
// from the notes still standing, so going back over a passage replaces its
// points instead of adding to them.

import type { NoteScore } from '../noteScorer';

/** 'skip': too short to judge fairly, so it neither scores nor breaks a streak. */
export type Grade = 'perfect' | 'good' | 'close' | 'miss' | 'skip';

export type Hint = 'low' | 'high' | 'silent' | null;

export interface JudgedNote {
	readonly grade: Grade;
	readonly hint: Hint;
}

const PERFECT_CENTS = 12;
const PERFECT_COVERAGE = 0.85;

const POINTS: Record<Grade, number> = { perfect: 100, good: 75, close: 40, miss: 0, skip: 0 };
/** Streak length needed for each multiplier, longest first. */
const MULTIPLIERS: readonly [streak: number, times: number][] = [
	[20, 4],
	[10, 3],
	[5, 2]
];

export function judge(score: Pick<NoteScore, 'verdict' | 'medianCents' | 'coverage'>): JudgedNote {
	const cents = score.medianCents;
	const hint: Hint = cents === null ? 'silent' : cents < 0 ? 'low' : 'high';
	switch (score.verdict) {
		case 'green':
			return {
				grade: cents !== null && Math.abs(cents) <= PERFECT_CENTS && score.coverage >= PERFECT_COVERAGE ? 'perfect' : 'good',
				hint: null
			};
		case 'amber':
			return { grade: 'close', hint };
		case 'red':
			return { grade: 'miss', hint };
		case 'unscored':
			return { grade: 'skip', hint: null };
	}
}

export function multiplierFor(streak: number): number {
	return MULTIPLIERS.find(([needed]) => streak >= needed)?.[1] ?? 1;
}

export interface GameTotals {
	readonly points: number;
	/** In-tune notes in a row, up to the last judged note. */
	readonly streak: number;
	readonly bestStreak: number;
	readonly multiplier: number;
	/** Notes that counted (everything but 'skip'). */
	readonly judged: number;
	readonly counts: Readonly<Record<Grade, number>>;
	/** 0 to 1; a close note counts half. 0 before anything is judged. */
	readonly accuracy: number;
	readonly stars: 0 | 1 | 2 | 3;
}

/** Totals over judged notes keyed by their index in the part. */
export function totalsOf(notes: ReadonlyMap<number, JudgedNote>): GameTotals {
	const counts: Record<Grade, number> = { perfect: 0, good: 0, close: 0, miss: 0, skip: 0 };
	let points = 0;
	let streak = 0;
	let bestStreak = 0;
	for (const [, { grade }] of [...notes].sort((a, b) => a[0] - b[0])) {
		counts[grade]++;
		if (grade === 'skip') continue;
		if (grade === 'perfect' || grade === 'good') streak++;
		else if (grade === 'miss') streak = 0;
		bestStreak = Math.max(bestStreak, streak);
		points += POINTS[grade] * multiplierFor(streak);
	}
	const judged = notes.size - counts.skip;
	const accuracy = judged > 0 ? (counts.perfect + counts.good + counts.close / 2) / judged : 0;
	const stars = accuracy >= 0.9 ? 3 : accuracy >= 0.7 ? 2 : accuracy >= 0.5 ? 1 : 0;
	return { points, streak, bestStreak, multiplier: multiplierFor(streak), judged, counts, accuracy, stars };
}

const MIN_LEANING = 4;
const LEANING_SHARE = 0.75;

/** Whether the notes that were nearly right lie mostly on one side of the
 * pitch. Misses are left out: a wrong note is not a flat one. */
export function leaning(notes: ReadonlyMap<number, JudgedNote>): 'low' | 'high' | null {
	const close = [...notes.values()].filter((note) => note.grade === 'close');
	for (const side of ['low', 'high'] as const) {
		const count = close.filter((note) => note.hint === side).length;
		if (count >= MIN_LEANING && count >= close.length * LEANING_SHARE) return side;
	}
	return null;
}

export interface BestResult {
	readonly points: number;
	readonly accuracy: number;
}

const bestKey = (pieceId: string, part: string) => `divisi:sing-best:${pieceId}:${part}`;

export function loadBest(pieceId: string, part: string): BestResult | null {
	try {
		const best = JSON.parse(localStorage.getItem(bestKey(pieceId, part)) ?? 'null');
		return typeof best?.points === 'number' && typeof best?.accuracy === 'number' ? best : null;
	} catch {
		return null;
	}
}

export function saveBest(pieceId: string, part: string, best: BestResult): void {
	try {
		localStorage.setItem(bestKey(pieceId, part), JSON.stringify({ points: best.points, accuracy: best.accuracy }));
	} catch {
		// Private browsing: the best score just does not last.
	}
}
