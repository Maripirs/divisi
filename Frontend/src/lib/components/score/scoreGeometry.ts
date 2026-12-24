// Where things are on the engraved score, and how a hand-drawn mark holds on
// to the music when the score reflows.
//
// The score re-engraves for every zoom level, screen width and choice of
// visible parts, so a mark can't be stored as a position on a page. Instead
// it hangs on an anchor: a measure, a part's staff, and how far across that
// measure. From there:
// - a stamp, a text, or a stroke inside one measure keeps its exact shape,
//   as offsets from the anchor in staff spaces (so it scales with the notes);
// - a stroke across barlines (a hairpin, a phrase arc) stores every point as
//   a position in the music, so it stretches with the measures it covers and
//   splits in two when a line break lands inside it.
//
// Lengths are in "units" of 120 staff spaces, about the width of a printed
// page. That is what the PDF layer's page-width unit comes to, so pen widths,
// stamp sizes and the eraser radius mean the same on both.
//
// Pure: both score renderers report a `ScoreGeometry`, nothing here knows
// which one.

import type { MarkAnchor, MarkupMark } from '$lib/api/pieceMarkup';

export const STAFF_SPACES_PER_UNIT = 120;

export type Point = [number, number];

/** One measure of one staff, in px within the score's own content box. */
export interface StaffMeasure {
	/** 0-based within this score. */
	measure: number;
	/** 0-based, top to bottom. */
	staff: number;
	x: number;
	width: number;
	/** The staff's top line. */
	top: number;
}

export interface ScoreGeometry {
	/** Px between two staff lines. */
	space: number;
	/** The content box, in px. */
	width: number;
	height: number;
	measures: readonly StaffMeasure[];
}

/** What a score section adds to its geometry: which measure of the piece it
 * starts at, and the part ids each staff answers to (more than one when two
 * parts share a staff). */
export interface ScorePlacement {
	firstMeasure: number;
	staffKeys: readonly (readonly string[])[];
}

/** A mark placed on the current layout, in units from the content box's top
 * left. `segments` replaces `points` for strokes. */
export type PlacedMark = MarkupMark & { segments?: Point[][] };

export function unitPx(geometry: ScoreGeometry): number {
	return geometry.space * STAFF_SPACES_PER_UNIT;
}

/** The staff and measure nearest a px point: nearest line of music first,
 * then the measure on it. */
export function nearestStaffMeasure(geometry: ScoreGeometry, x: number, y: number): StaffMeasure | null {
	const bottomOf = (box: StaffMeasure) => box.top + 4 * geometry.space;
	const distance = (value: number, from: number, to: number) => Math.max(from - value, value - to, 0);
	let best: StaffMeasure | null = null;
	let bestY = Infinity;
	let bestX = Infinity;
	for (const box of geometry.measures) {
		const dy = distance(y, box.top, bottomOf(box));
		const dx = distance(x, box.x, box.x + box.width);
		if (dy < bestY - 0.5 || (dy < bestY + 0.5 && dx < bestX)) {
			best = box;
			bestY = dy;
			bestX = dx;
		}
	}
	return best;
}

function rowOf(geometry: ScoreGeometry, box: StaffMeasure): StaffMeasure[] {
	return geometry.measures
		.filter((other) => other.staff === box.staff && Math.abs(other.top - box.top) < 1)
		.sort((a, b) => a.measure - b.measure);
}

function anchorTo(
	box: StaffMeasure,
	x: number,
	placement: ScorePlacement,
	span = false
): MarkAnchor | null {
	const staff = placement.staffKeys[box.staff]?.[0];
	if (staff === undefined) return null;
	return { measure: placement.firstMeasure + box.measure, staff, fx: (x - box.x) / box.width, span };
}

export type EncodedPoint = { anchor: MarkAnchor; x: number; y: number };

/** Anchors a stamp or text placed at `point` (units). `null` when there is no
 * music to hang it on. */
export function encodePoint(
	geometry: ScoreGeometry,
	placement: ScorePlacement,
	point: Point
): EncodedPoint | null {
	const unit = unitPx(geometry);
	const [x, y] = [point[0] * unit, point[1] * unit];
	const box = nearestStaffMeasure(geometry, x, y);
	const anchor = box && anchorTo(box, x, placement);
	// `fx` carries all of x, so the offset is purely vertical.
	return anchor ? { anchor, x: 0, y: (y - box.top) / unit } : null;
}

/** Anchors a stroke drawn through `points` (units). */
export function encodeStroke(
	geometry: ScoreGeometry,
	placement: ScorePlacement,
	points: readonly Point[]
): { anchor: MarkAnchor; points: Point[] } | null {
	if (points.length === 0) return null;
	const unit = unitPx(geometry);
	const px = points.map(([x, y]): Point => [x * unit, y * unit]);
	const xs = px.map(([x]) => x);
	const ys = px.map(([, y]) => y);
	const [left, right] = [Math.min(...xs), Math.max(...xs)];
	const centerX = (left + right) / 2;
	const box = nearestStaffMeasure(geometry, centerX, (Math.min(...ys) + Math.max(...ys)) / 2);
	if (!box) return null;
	const row = rowOf(geometry, box);
	const measureAt = (x: number) => row.findLast((candidate) => candidate.x <= x) ?? row[0];
	const span = measureAt(left) !== measureAt(right);
	const anchor = anchorTo(box, centerX, placement, span);
	if (!anchor) return null;
	return {
		anchor,
		points: px.map(([x, y]): Point => {
			const dy = (y - box.top) / unit;
			if (!span) return [(x - centerX) / unit, dy];
			const at = measureAt(x);
			// Stay just inside the line: a point past its last barline would
			// otherwise belong to the next line's first measure.
			const across = Math.min(0.999, Math.max(0, (x - at.x) / at.width));
			return [placement.firstMeasure + at.measure + across, dy];
		})
	};
}

/** Places a stored mark on the current layout, or `null` when what it hangs
 * on isn't shown here (another section, or a part that is switched off). */
export function placeMark(
	geometry: ScoreGeometry,
	placement: ScorePlacement,
	mark: MarkupMark
): PlacedMark | null {
	const { anchor } = mark;
	if (!anchor) return null;
	const staff = placement.staffKeys.findIndex((keys) => keys.includes(anchor.staff));
	if (staff < 0) return null;
	const unit = unitPx(geometry);
	const boxAt = (measure: number) =>
		geometry.measures.find((box) => box.staff === staff && box.measure === measure - placement.firstMeasure);

	if (anchor.span && mark.points) {
		const segments: Point[][] = [];
		let line: number | undefined;
		for (const [position, dy] of mark.points) {
			const measure = Math.floor(position);
			const box = boxAt(measure);
			if (!box) {
				line = undefined;
				continue;
			}
			if (line === undefined || Math.abs(line - box.top) > 1) segments.push([]);
			line = box.top;
			segments[segments.length - 1].push([
				(box.x + (position - measure) * box.width) / unit,
				box.top / unit + dy
			]);
		}
		return segments.length > 0 ? { ...mark, segments } : null;
	}

	const box = boxAt(anchor.measure);
	if (!box) return null;
	const originX = (box.x + anchor.fx * box.width) / unit;
	const originY = box.top / unit;
	if (mark.points) {
		return { ...mark, segments: [mark.points.map(([dx, dy]): Point => [originX + dx, originY + dy])] };
	}
	return { ...mark, x: originX + (mark.x ?? 0), y: originY + (mark.y ?? 0) };
}

/** Room kept below the last line of music, in staff spaces, for lyrics and
 * low notes. */
const LAST_LINE_ROOM = 12;

/** Each line of music as a vertical px range, all its staves included, with
 * some room for what sits above and below them. For page turns. */
export function systemRanges(geometry: ScoreGeometry): { top: number; bottom: number; firstMeasure: number }[] {
	const byMeasure = new Map<number, { top: number; bottom: number }>();
	for (const box of geometry.measures) {
		const range = byMeasure.get(box.measure);
		const bottom = box.top + 4 * geometry.space;
		if (!range) byMeasure.set(box.measure, { top: box.top, bottom });
		else {
			range.top = Math.min(range.top, box.top);
			range.bottom = Math.max(range.bottom, bottom);
		}
	}
	const systems: { top: number; bottom: number; firstMeasure: number }[] = [];
	for (const [firstMeasure, range] of [...byMeasure].sort(([a], [b]) => a - b)) {
		const last = systems[systems.length - 1];
		if (!last || Math.abs(last.top - range.top) > 1) systems.push({ ...range, firstMeasure });
	}
	// Split the gap between lines so notes and lyrics in it stay with theirs.
	return systems.map((system, i) => ({
		firstMeasure: system.firstMeasure,
		top: i === 0 ? 0 : (systems[i - 1].bottom + system.top) / 2,
		bottom:
			i === systems.length - 1
				? Math.min(geometry.height, system.bottom + LAST_LINE_ROOM * geometry.space)
				: (system.bottom + systems[i + 1].top) / 2
	}));
}
