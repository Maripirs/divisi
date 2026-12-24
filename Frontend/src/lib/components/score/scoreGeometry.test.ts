import { describe, expect, it } from 'vitest';
import type { MarkupMark } from '$lib/api/pieceMarkup';
import {
	encodePoint,
	encodeStroke,
	nearestStaffMeasure,
	placeMark,
	systemRanges,
	unitPx,
	type Point,
	type ScoreGeometry,
	type ScorePlacement
} from './scoreGeometry';

/** `count` measures over two staves (soprano, alto), `perLine` to a line. */
function layout(perLine: number, measureWidth: number, space = 10, count = 8): ScoreGeometry {
	const measures = [];
	for (let measure = 0; measure < count; measure++) {
		for (const staff of [0, 1]) {
			measures.push({
				measure,
				staff,
				x: 50 + (measure % perLine) * measureWidth,
				width: measureWidth,
				top: 40 + Math.floor(measure / perLine) * 300 + staff * 100
			});
		}
	}
	return { space, width: 1000, height: 1300, measures };
}

const both: ScorePlacement = { firstMeasure: 0, staffKeys: [['soprano'], ['alto', 'alto-2']] };
const wide = layout(4, 200);
const narrow = layout(2, 300, 20);

function mark(fields: Partial<MarkupMark>): MarkupMark {
	return {
		id: 'm', userId: 'u', pieceId: 'p', scope: 'personal', pageNumber: 1, kind: 'stroke', color: '#000',
		width: 0.003, points: null, stampType: null, x: null, y: null, text: null, timeMs: null, anchor: null,
		createdAt: '', ...fields
	};
}

const toUnits = (geometry: ScoreGeometry, points: Point[]) =>
	points.map(([x, y]): Point => [x / unitPx(geometry), y / unitPx(geometry)]);
const toPx = (geometry: ScoreGeometry, points: Point[]) =>
	points.map(([x, y]): Point => [x * unitPx(geometry), y * unitPx(geometry)]);

function expectPoints(actual: Point[], expected: Point[]) {
	expect(actual).toHaveLength(expected.length);
	actual.forEach(([x, y], i) => {
		expect(x).toBeCloseTo(expected[i][0], 1);
		expect(y).toBeCloseTo(expected[i][1], 1);
	});
}

function drawStroke(geometry: ScoreGeometry, px: Point[]) {
	const encoded = encodeStroke(geometry, both, toUnits(geometry, px))!;
	return mark({ points: encoded.points, anchor: encoded.anchor });
}

describe('nearestStaffMeasure', () => {
	it('picks the nearest line of music before the nearest measure', () => {
		expect(nearestStaffMeasure(wide, 460, 150)).toMatchObject({ staff: 1, measure: 2 });
		expect(nearestStaffMeasure(wide, 460, 330)).toMatchObject({ staff: 0, measure: 6 });
	});
	it('takes the closest measure for a point in the margin', () => {
		expect(nearestStaffMeasure(wide, 5, 50)).toMatchObject({ staff: 0, measure: 0 });
	});
	it('has no answer without music', () => {
		expect(nearestStaffMeasure({ ...wide, measures: [] }, 0, 0)).toBeNull();
	});
});

describe('stamps and texts', () => {
	it('come back exactly where they were put on the same layout', () => {
		const point = toUnits(wide, [[500, 120]])[0];
		const encoded = encodePoint(wide, both, point)!;
		const placed = placeMark(wide, both, mark({ kind: 'stamp', ...encoded }))!;
		expectPoints([[placed.x!, placed.y!]], [point]);
	});
	it('follow their spot in the measure when the score reflows', () => {
		// A quarter into measure 5, two staff spaces above the soprano staff.
		const encoded = encodePoint(wide, both, toUnits(wide, [[300, 320]])[0])!;
		expect(encoded.anchor).toEqual({ measure: 5, staff: 'soprano', fx: 0.25, span: false });
		const placed = placeMark(narrow, both, mark({ kind: 'stamp', ...encoded }))!;
		// Measure 5 is now second on the third line; spaces are twice as big.
		expectPoints(toPx(narrow, [[placed.x!, placed.y!]]), [[50 + 300 + 75, 640 - 40]]);
	});
});

describe('strokes', () => {
	const circle: Point[] = [[480, 40], [500, 60], [480, 80], [460, 60]];
	it('inside one measure keep their shape and scale with the notes', () => {
		const stored = drawStroke(wide, circle);
		expect(stored.anchor).toMatchObject({ measure: 2, span: false });
		expectPoints(toPx(wide, placeMark(wide, both, stored)!.segments![0]), circle);
		const [reflowed] = placeMark(narrow, both, stored)!.segments!;
		const xs = toPx(narrow, reflowed).map(([x]) => x);
		expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(80);
	});

	const hairpin: Point[] = [[350, 90], [450, 95], [550, 90]];
	it('across a barline stretch with the measures they cover', () => {
		const stored = drawStroke(layout(4, 200), hairpin);
		expect(stored.anchor!.span).toBe(true);
		expectPoints(toPx(wide, placeMark(wide, both, stored)!.segments![0]), hairpin);
		const stretched = placeMark(layout(4, 230), both, stored)!.segments![0];
		expectPoints(toPx(wide, stretched), [[50 + 230 * 1.5, 90], [510, 95], [50 + 230 * 2.5, 90]]);
	});
	it('split when a line break falls inside them', () => {
		const placed = placeMark(layout(2, 200), both, drawStroke(wide, hairpin))!;
		expect(placed.segments!.map((segment) => segment.length)).toEqual([1, 2]);
		// The second half continues at the start of the next line.
		expectPoints(toPx(wide, placed.segments![1]), [[50, 395], [150, 390]]);
	});
	it('stay on their own line when they run off its end', () => {
		const stored = drawStroke(wide, [[700, 60], [900, 60]]);
		expect(Math.max(...stored.points!.map(([position]) => position))).toBeLessThan(4);
	});
});

describe('what a mark hangs on', () => {
	const onAlto = drawStroke(wide, [[460, 140], [480, 160]]);
	it('hides with a switched-off part and finds its staff again in another view', () => {
		const single = (key: string) => placeMark(wide, { firstMeasure: 0, staffKeys: [[key]] }, onAlto);
		expect(onAlto.anchor!.staff).toBe('alto');
		expect(single('soprano')).toBeNull();
		expect(single('alto')).not.toBeNull();
	});
	it('matches any part sharing a staff', () => {
		const second = { ...onAlto, anchor: { ...onAlto.anchor!, staff: 'alto-2' } };
		expect(placeMark(wide, both, second)).not.toBeNull();
	});
	it('counts measures from the start of the piece in a later section', () => {
		const section: ScorePlacement = { ...both, firstMeasure: 40 };
		const encoded = encodePoint(wide, section, toUnits(wide, [[460, 60]])[0])!;
		expect(encoded.anchor.measure).toBe(42);
		expect(placeMark(wide, section, mark({ kind: 'stamp', ...encoded }))).not.toBeNull();
		expect(placeMark(wide, both, mark({ kind: 'stamp', ...encoded }))).toBeNull();
	});
});

describe('systemRanges', () => {
	it('gives one range per line, down to just below the last', () => {
		const ranges = systemRanges(wide);
		expect(ranges).toHaveLength(2);
		expect(ranges[0]).toEqual({ top: 0, bottom: 260, firstMeasure: 0 });
		expect(ranges[1]).toEqual({ top: 260, bottom: 600, firstMeasure: 4 });
	});
});
