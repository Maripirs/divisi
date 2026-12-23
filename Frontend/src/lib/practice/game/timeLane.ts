// The sing game's score is one endless staff line that slides under a fixed
// playhead. Engraved spacing is not proportional to time (a whole-bar rest is
// narrower than four quavers), so sliding it as engraved would lurch. This
// re-spaces an engine layout so x follows time: every stretch between two
// onsets is widened to the same pixels per whole note. Only blank space
// stretches; noteheads, accidentals, clefs and syllables keep their shape.
// Music too dense for that speed keeps its engraved width, and simply slides
// a little faster there.
//
// Pure TypeScript over the engine's plain layout data (type-only imports).

import type { DrawOp, LaidOutMeasure, LaidOutScore, NoteId, OnsetIndex } from 'notation-engine';

/** The slice of an engine `Score` this reads. */
export interface LaneScore {
	readonly staves: readonly {
		readonly measures: readonly {
			readonly notes: readonly { readonly id: NoteId; readonly isGrace: boolean; readonly isRest: boolean; readonly durationWholes: number }[];
		}[];
	}[];
}

export interface TimeLane {
	/** The re-spaced layout: hand it to the engine's `CanvasRenderer`. */
	readonly layout: LaidOutScore;
	/** Where a moment in the music sits, px. Smooth, always increasing, and
	 * defined before the start and after the end too. */
	xAt(wholes: number): number;
	/** The inverse of `xAt`. */
	wholesAt(x: number): number;
	/** The end of the music, whole notes. */
	readonly endWholes: number;
	/** Each measure's start, whole notes. */
	readonly measureStarts: readonly number[];
}

// The even speed's bounds, in staff spaces per whole note: a quarter is never
// spread thinner than 5 spaces nor (from this rule) wider than 11.
const MIN_SPACES_PER_WHOLE = 20;
const MAX_SPACES_PER_WHOLE = 44;
/** The share of the music, by time, that should fit at the even speed. */
const FIT_SHARE = 0.8;

interface Point {
	w: number;
	x: number;
}

export function buildTimeLane(layout: LaidOutScore, score: LaneScore, onsets: Pick<OnsetIndex, 'onsetWholes'>): TimeLane {
	const ss = layout.staffSpacePx;
	const { points, measureStarts } = onsetPoints(layout, score, onsets);
	const speed = evenSpeed(points, ss);
	const warp = buildWarp(points, rigidZones(layout), speed);
	const lane = points.map((p) => ({ w: p.w, x: warp(p.x) }));
	const curve = monotoneCurve(lane);
	return {
		layout: warpLayout(layout, warp),
		xAt: curve.at,
		wholesAt: curve.inverse,
		endWholes: points.length > 0 ? points[points.length - 1].w : 0,
		measureStarts
	};
}

/** One point per onset (its leftmost head's centre) plus the end of the
 * music, strictly increasing in both time and x. */
function onsetPoints(
	layout: LaidOutScore,
	score: LaneScore,
	onsets: Pick<OnsetIndex, 'onsetWholes'>
): { points: Point[]; measureStarts: number[] } {
	const ss = layout.staffSpacePx;
	const centre = new Map<NoteId, number>();
	const regions: { x: number; right: number }[] = [];
	for (const measure of layout.measures) {
		for (const note of measure.notes) centre.set(note.id, note.bounds.x + note.bounds.width / 2);
		if (measure.staffIndex === 0) regions[measure.index] = { x: measure.region.x, right: measure.region.x + measure.region.width };
	}
	const byOnset = new Map<number, number>();
	const measureStarts: number[] = [];
	let end = 0;
	for (const staff of score.staves) {
		staff.measures.forEach((measure, index) => {
			const notes = measure.notes.filter((note) => !note.isGrace);
			// A lone rest is centred in its bar, but its silence starts at the
			// barline.
			const loneRest = notes.length === 1 && notes[0].isRest;
			for (const note of notes) {
				const onset = onsets.onsetWholes(note.id);
				let x = centre.get(note.id);
				if (onset === undefined) continue;
				const w = Math.round(onset * 1e6) / 1e6;
				if (measureStarts[index] === undefined || w < measureStarts[index]) measureStarts[index] = w;
				end = Math.max(end, w + note.durationWholes);
				if (x === undefined) continue;
				if (loneRest && regions[index]) x = Math.min(x, regions[index].x + ss);
				byOnset.set(w, Math.min(byOnset.get(w) ?? Infinity, x));
			}
		});
	}
	const points: Point[] = [];
	for (const [w, x] of [...byOnset].sort((a, b) => a[0] - b[0])) {
		if (points.length === 0 || x > points[points.length - 1].x) points.push({ w, x });
	}
	const last = points[points.length - 1];
	if (last && end > last.w) {
		const right = regions[regions.length - 1]?.right ?? last.x + 4 * ss;
		points.push({ w: end, x: Math.max(last.x + ss, right - ss / 2) });
	}
	return { points, measureStarts };
}

/** Pixels per whole note that `FIT_SHARE` of the music fits at. */
function evenSpeed(points: readonly Point[], ss: number): number {
	const needs: { speed: number; time: number }[] = [];
	let total = 0;
	for (let i = 0; i + 1 < points.length; i++) {
		const time = points[i + 1].w - points[i].w;
		needs.push({ speed: (points[i + 1].x - points[i].x) / time, time });
		total += time;
	}
	needs.sort((a, b) => a.speed - b.speed);
	let covered = 0;
	let speed = MIN_SPACES_PER_WHOLE * ss;
	for (const need of needs) {
		speed = need.speed;
		covered += need.time;
		if (covered >= total * FIT_SHARE) break;
	}
	return Math.min(MAX_SPACES_PER_WHOLE * ss, Math.max(MIN_SPACES_PER_WHOLE * ss, speed));
}

type Zone = [from: number, to: number];

/** Stretches of x that must not be stretched: around every glyph and head. */
function rigidZones(layout: LaidOutScore): Zone[] {
	const ss = layout.staffSpacePx;
	const zones: Zone[] = [];
	for (const measure of layout.measures) {
		for (const { bounds } of measure.notes) zones.push([bounds.x - 0.4 * ss, bounds.x + bounds.width + 0.4 * ss]);
		for (const op of measure.ops) {
			// A clef is the widest header glyph; anything tied to a note is no
			// wider than a head and its flag.
			if (op.kind === 'glyph') zones.push([op.x - 0.1 * ss, op.x + (op.noteId ? 1.4 : 2.7) * ss]);
		}
	}
	zones.sort((a, b) => a[0] - b[0]);
	const merged: Zone[] = [];
	for (const zone of zones) {
		const last = merged[merged.length - 1];
		if (last && zone[0] <= last[1]) last[1] = Math.max(last[1], zone[1]);
		else merged.push([zone[0], zone[1]]);
	}
	return merged;
}

/** x as engraved -> x on the lane: slope 1 inside rigid zones and outside the
 * music, stretched in the blanks between. */
function buildWarp(points: readonly Point[], zones: readonly Zone[], speed: number): (x: number) => number {
	const from: number[] = [];
	const to: number[] = [];
	let shift = 0;
	const mark = (x: number) => {
		if (from.length > 0 && x <= from[from.length - 1]) {
			to[to.length - 1] = from[from.length - 1] + shift;
			return;
		}
		from.push(x);
		to.push(x + shift);
	};
	if (points.length === 0) return (x) => x;
	mark(points[0].x);
	let z = 0;
	for (let i = 0; i + 1 < points.length; i++) {
		const a = points[i];
		const b = points[i + 1];
		const extra = speed * (b.w - a.w) - (b.x - a.x);
		if (extra > 0) {
			while (z < zones.length && zones[z][1] <= a.x) z++;
			const blanks: Zone[] = [];
			let cursor = a.x;
			for (let k = z; k < zones.length && zones[k][0] < b.x; k++) {
				if (zones[k][0] > cursor) blanks.push([cursor, zones[k][0]]);
				cursor = Math.max(cursor, zones[k][1]);
			}
			if (cursor < b.x) blanks.push([cursor, b.x]);
			const room = blanks.reduce((sum, [p, q]) => sum + q - p, 0);
			// No blank to speak of (tightly packed accidentals): stretch it all.
			const use: Zone[] = room > 1 ? blanks : [[a.x, b.x]];
			const width = room > 1 ? room : b.x - a.x;
			for (const [p, q] of use) {
				mark(p);
				shift += (extra * (q - p)) / width;
				mark(q);
			}
		}
		mark(b.x);
	}
	return (x) => {
		const last = from.length - 1;
		if (x <= from[0]) return x;
		if (x >= from[last]) return x + to[last] - from[last];
		const i = lastAtOrBefore(from, x);
		return to[i] + ((x - from[i]) * (to[i + 1] - to[i])) / (from[i + 1] - from[i]);
	};
}

function lastAtOrBefore(sorted: readonly number[], value: number): number {
	let lo = 0;
	let hi = sorted.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (sorted[mid] <= value) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

function warpLayout(layout: LaidOutScore, warp: (x: number) => number): LaidOutScore {
	const op = (o: DrawOp) => warpOp(o, warp, layout.staffSpacePx);
	const measures: LaidOutMeasure[] = layout.measures.map((measure) => ({
		...measure,
		region: span(measure.region, warp),
		ops: measure.ops.map(op),
		notes: measure.notes.map((note) => ({ id: note.id, bounds: slide(note.bounds, warp) }))
	}));
	return { ...layout, width: warp(layout.width), measures, partDecorations: layout.partDecorations.map(op) };
}

function span<T extends { x: number; width: number }>(box: T, warp: (x: number) => number): T {
	const x = warp(box.x);
	return { ...box, x, width: warp(box.x + box.width) - x };
}

function slide<T extends { x: number; width: number }>(box: T, warp: (x: number) => number): T {
	const centre = box.x + box.width / 2;
	return { ...box, x: box.x + warp(centre) - centre };
}

function warpOp(op: DrawOp, warp: (x: number) => number, ss: number): DrawOp {
	switch (op.kind) {
		case 'glyph':
			return { ...op, x: warp(op.x) };
		case 'text':
			return op.clip ? { ...op, x: warp(op.x), clip: span(op.clip, warp) } : { ...op, x: warp(op.x) };
		case 'rect': {
			// Stems, barlines, hyphens and ledger lines move whole; staff lines,
			// beams and extender lines follow both their ends.
			const ledger = op.noteId !== undefined && op.height < 0.3 * ss && op.width < 3 * ss;
			return ledger || op.width < 0.9 * ss ? slide(op, warp) : span(op, warp);
		}
		case 'curve':
			return { ...op, x0: warp(op.x0), cx0: warp(op.cx0), cx1: warp(op.cx1), x1: warp(op.x1) };
	}
}

/** A smooth increasing curve through `points` (Fritsch-Carlson monotone
 * cubic), straight beyond both ends, so a change of speed eases in. */
function monotoneCurve(points: readonly Point[]): { at(w: number): number; inverse(x: number): number } {
	const n = points.length;
	if (n < 2) {
		const x0 = points[0]?.x ?? 0;
		const w0 = points[0]?.w ?? 0;
		return { at: (w) => x0 + (w - w0) * 100, inverse: (x) => w0 + (x - x0) / 100 };
	}
	const ws = points.map((p) => p.w);
	const xs = points.map((p) => p.x);
	const slope: number[] = [];
	for (let i = 0; i + 1 < n; i++) slope.push((xs[i + 1] - xs[i]) / (ws[i + 1] - ws[i]));
	const tangent = new Array<number>(n);
	tangent[0] = slope[0];
	tangent[n - 1] = slope[n - 2];
	// The harmonic mean never exceeds three times the smaller slope, which is
	// what keeps the curve increasing.
	for (let i = 1; i + 1 < n; i++) tangent[i] = (2 * slope[i - 1] * slope[i]) / (slope[i - 1] + slope[i]);

	const at = (w: number): number => {
		if (w <= ws[0]) return xs[0] + (w - ws[0]) * tangent[0];
		if (w >= ws[n - 1]) return xs[n - 1] + (w - ws[n - 1]) * tangent[n - 1];
		const i = lastAtOrBefore(ws, w);
		const h = ws[i + 1] - ws[i];
		const t = (w - ws[i]) / h;
		const t2 = t * t;
		const t3 = t2 * t;
		return (
			(2 * t3 - 3 * t2 + 1) * xs[i] +
			(t3 - 2 * t2 + t) * h * tangent[i] +
			(-2 * t3 + 3 * t2) * xs[i + 1] +
			(t3 - t2) * h * tangent[i + 1]
		);
	};
	const inverse = (x: number): number => {
		if (x <= xs[0]) return ws[0] + (x - xs[0]) / tangent[0];
		if (x >= xs[n - 1]) return ws[n - 1] + (x - xs[n - 1]) / tangent[n - 1];
		const i = lastAtOrBefore(xs, x);
		let lo = ws[i];
		let hi = ws[i + 1];
		for (let k = 0; k < 40; k++) {
			const mid = (lo + hi) / 2;
			if (at(mid) < x) lo = mid;
			else hi = mid;
		}
		return (lo + hi) / 2;
	};
	return { at, inverse };
}
