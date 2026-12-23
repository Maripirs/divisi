// The sing game's stage: the score line sliding under a fixed playhead, a
// pill behind every note as long as the note is held, and the singer's trail
// on top. Owns three stacked canvases and all drawing; the component tells it
// where the music is and what was sung.

import type { CanvasRenderer, DrawOp, LaidOutScore, NoteId } from 'notation-engine';
import { mixHex, THEME_PALETTES, VERDICT_INKS, type ResolvedTheme } from '../../theme';
import type { SingAlongReading } from '../singAlong';
import type { GamePart } from './gamePart';
import type { Grade, JudgedNote } from './gameScore';
import { placePitch } from './pitchTrail';
import { buildTimeLane, type TimeLane } from './timeLane';

type Engine = typeof import('notation-engine');

/** Everything the stage paints with. All `#rrggbb`. */
export interface StageColors {
	ink: string;
	paper: string;
	paperAlt: string;
	accent: string;
	inTune: string;
	close: string;
	off: string;
	free: string;
}

/** The stage in one of the app's themes: the score view's paper and ink, the
 * accent for the notes to sing, and the sing-along verdict inks. */
export function stageColors(theme: ResolvedTheme): StageColors {
	const palette = THEME_PALETTES[theme];
	const verdict = VERDICT_INKS[theme];
	return {
		ink: palette.ink,
		paper: palette.surface,
		paperAlt: mixHex(palette.surface, palette.accent, 0.05),
		accent: palette.accent,
		inTune: verdict.green,
		close: verdict.amber,
		off: verdict.red,
		free: palette.muted
	};
}

const LABEL_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function gradeInk(grade: Grade, colors: StageColors): string | null {
	switch (grade) {
		case 'perfect':
		case 'good':
			return colors.inTune;
		case 'close':
			return colors.close;
		case 'miss':
			return colors.off;
		case 'skip':
			return null;
	}
}

type Tune = 'inTune' | 'close' | 'off' | 'free';

interface TrailPoint {
	readonly wholes: number;
	/** Staff positions away from the reference head. */
	readonly offset: number;
	readonly step: number;
	readonly head: number;
	readonly tune: Tune;
	/** Starts a new stroke. */
	readonly gap: boolean;
}

interface Spark {
	x: number;
	y: number;
	vx: number;
	vy: number;
	born: number;
}

interface Label {
	readonly text: string;
	readonly grade: Grade;
	readonly wholes: number;
	readonly born: number;
}

const LABEL_MS = 1100;
const SPARK_MS = 520;
/** A jump this large (staff positions) between two frames is a new sound or
 * a detector slip, not a slide: the trail breaks rather than draw a spike. */
const BREAK_POSITIONS = 4;
/** Silence longer than this (whole notes) breaks the trail. */
const BREAK_WHOLES = 1 / 16;

export interface StageCanvases {
	back: HTMLCanvasElement;
	score: HTMLCanvasElement;
	front: HTMLCanvasElement;
}

/** About one cycle of a slow vibrato. */
export const VIBRATO_MS = 180;

export interface TrailSettings {
	toleranceCents: number;
	closeCents: number;
	anyOctave: boolean;
	/** How far back a vibrato is averaged. */
	vibratoWholes: number;
}

export class GameStage {
	readonly #engine: Engine;
	readonly #canvases: StageCanvases;
	readonly #font: string;
	readonly #calm: boolean;
	#colors: StageColors;
	#part: GamePart | null = null;
	#layout: LaidOutScore | null = null;
	#lane: TimeLane | null = null;
	#renderer: CanvasRenderer | null = null;
	#headers = new Map<string, { renderer: CanvasRenderer; width: number; top: number }>();
	#headerEnd = 0;
	#bounds = new Map<NoteId, { x: number; y: number }>();
	#width = 0;
	#height = 0;
	#ratio = 1;
	#zoom = 1;
	#offsetY = 0;
	#wholes = 0;
	#trail: TrailPoint[] = [];
	#lastVoiced: TrailPoint | null = null;
	#recent: { step: number; wholes: number; cents: number }[] = [];
	#cursor = 0;
	#loop: { from: number; to: number } | null = null;
	#grades = new Map<number, Grade>();
	#sparks: Spark[] = [];
	#labels: Label[] = [];

	private constructor(engine: Engine, canvases: StageCanvases, font: string, colors: StageColors) {
		this.#engine = engine;
		this.#colors = colors;
		this.#canvases = canvases;
		this.#font = font;
		this.#calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
	}

	static async create(engine: Engine, canvases: StageCanvases, colors: StageColors, fontUrl?: string): Promise<GameStage> {
		return new GameStage(engine, canvases, await engine.loadSmuflFont(fontUrl), colors);
	}

	/** Where the playhead stands, px from the stage's left edge. */
	get playheadX(): number {
		// Zoomed in, the pinned clef and key need room, and the trail some more.
		const clear = Math.min((this.#layout?.staffSpacePx ?? 0) * 8.5, this.#width * 0.62);
		return Math.round(Math.max(clear, Math.min(this.#width * 0.4, 340)));
	}

	/** Repaints in another theme, keeping the trail and grades. */
	setColors(colors: StageColors): void {
		this.#colors = colors;
		if (!this.#layout) return;
		this.#renderer = this.#newRenderer(this.#layout);
		this.#headers.clear();
		this.#paintNotes();
	}

	setPart(part: GamePart): void {
		this.#part = part;
		this.clear();
		this.#relayout();
	}

	/** Notes this many times their fitted size; the playhead stays put. */
	setZoom(zoom: number): void {
		if (zoom === this.#zoom) return;
		this.#zoom = zoom;
		this.#sparks = [];
		this.#relayout();
	}

	resize(width: number, height: number): void {
		if (width === this.#width && height === this.#height) return;
		this.#width = width;
		this.#height = height;
		this.#ratio = Math.min(3, devicePixelRatio || 1);
		for (const canvas of Object.values(this.#canvases)) {
			canvas.width = Math.round(width * this.#ratio);
			canvas.height = Math.round(height * this.#ratio);
		}
		this.#relayout();
	}

	#relayout(): void {
		const part = this.#part;
		if (!part || this.#width === 0 || this.#height === 0) return;
		const plan = (ss: number) => this.#engine.layoutScore(part.score, { staffSpacePx: ss, paddingPx: ss * 2, header: false });
		// Everything scales with the staff space, so one trial layout gives the
		// size that fills the stage's height.
		const trial = plan(10);
		const limit = this.#width < 600 ? 15 : 18;
		const ss = Math.max(7, Math.min(limit, (10 * this.#height * 0.92) / trial.height)) * this.#zoom;
		const engraved = plan(ss);
		const lane = buildTimeLane(engraved, part.score, part.onsets);
		this.#lane = lane;
		this.#layout = lane.layout;
		this.#offsetY = (lane.layout.height - this.#height) / 2;
		this.#bounds.clear();
		for (const measure of lane.layout.measures) {
			for (const { id, bounds } of measure.notes) {
				this.#bounds.set(id, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
			}
		}
		const first = part.score.staves[0]?.measures[0]?.notes[0];
		this.#headerEnd = first ? (this.#bounds.get(first.id)?.x ?? 0) - ss * 2 : 0;
		this.#renderer = this.#newRenderer(lane.layout);
		this.#headers.clear();
		this.#paintNotes();
	}

	#newRenderer(layout: LaidOutScore, background: string | null = null): CanvasRenderer {
		return new this.#engine.CanvasRenderer(this.#canvases.score.getContext('2d')!, layout, {
			fontFamily: this.#font,
			labelFontFamily: LABEL_FONT,
			foreground: this.#colors.ink,
			background
		});
	}

	#paintNotes(): void {
		const inks = new Map<NoteId, string>();
		for (const [step, grade] of this.#grades) {
			const ink = gradeInk(grade, this.#colors);
			if (ink) for (const id of this.#part?.steps[step]?.noteIds ?? []) inks.set(id, ink);
		}
		this.#renderer?.setNoteColors(inks);
	}

	/** Forgets the trail and grades from `wholes` up to `until` (everything by
	 * default). */
	clear(wholes = -Infinity, until = Infinity): void {
		const steps = this.#part?.steps ?? [];
		const later = this.#trail.filter((point) => point.wholes >= until);
		// What follows the cleared stretch starts a stroke of its own.
		if (later.length > 0) later[0] = { ...later[0], gap: true };
		this.#trail = [...this.#trail.filter((point) => point.wholes < wholes), ...later];
		this.#lastVoiced = null;
		this.#cursor = 0;
		for (const step of [...this.#grades.keys()]) {
			const at = steps[step]?.wholes;
			if (at === undefined || (at >= wholes - 1e-6 && at < until - 1e-6)) this.#grades.delete(step);
		}
		this.#labels = [];
		this.#sparks = [];
		this.#paintNotes();
	}

	/** Adds one mic reading to the trail. */
	addReading({ wholes, midi }: SingAlongReading, settings: TrailSettings): void {
		const part = this.#part;
		if (!part || midi === null || part.steps.length === 0) return;
		const steps = part.steps;
		while (this.#cursor + 1 < steps.length && steps[this.#cursor + 1].wholes <= wholes) this.#cursor++;
		const step = steps[this.#cursor];
		const sounding = wholes >= step.wholes && wholes < step.wholes + step.durationWholes;
		const place = placePitch(midi, part.heads[this.#cursor], part.fifths[this.#cursor], settings.anyOctave);
		if (!place) return;
		const target = part.heads[this.#cursor][place.target];
		// As the scorer hears it: a vibrato counts by its centre. Only what was
		// sung on this note so far is known, so a reading in tune as it is counts too.
		const recent = this.#recent;
		if (recent.length > 0 && (recent[0].step !== this.#cursor || recent[recent.length - 1].wholes > wholes)) recent.length = 0;
		recent.push({ step: this.#cursor, wholes, cents: place.cents });
		while (recent[0].wholes < wholes - settings.vibratoWholes) recent.shift();
		const centre = recent.reduce((sum, one) => sum + one.cents, 0) / recent.length;
		const cents = Math.min(Math.abs(place.cents), Math.abs(centre));
		const last = this.#lastVoiced;
		const lastPosition = last ? part.heads[last.step][last.head].position + last.offset : 0;
		const point: TrailPoint = {
			wholes,
			offset: place.position - target.position,
			step: this.#cursor,
			head: place.target,
			tune: !sounding ? 'free' : cents <= settings.toleranceCents ? 'inTune' : cents <= settings.closeCents ? 'close' : 'off',
			gap: !last || wholes - last.wholes > BREAK_WHOLES || Math.abs(place.position - lastPosition) > BREAK_POSITIONS
		};
		// Readings come in order, except where a loop goes back before a trail
		// kept from later on.
		let at = this.#firstPointFrom(wholes);
		// Two frames can share a moment: the newer one goes after.
		while (this.#trail[at]?.wholes === wholes) at++;
		this.#trail.splice(at, 0, point);
		this.#lastVoiced = point;
		if (point.tune === 'inTune' && !this.#calm && this.#sparks.length < 70) {
			const now = performance.now();
			for (let i = 0; i < 2; i++) {
				this.#sparks.push({
					x: this.#pointX(point),
					y: this.#pointY(point),
					vx: -20 - Math.random() * 70,
					vy: (Math.random() - 0.5) * 90,
					born: now
				});
			}
		}
	}

	setGrade(step: number, judged: JudgedNote, text: string | null): void {
		this.#grades.set(step, judged.grade);
		this.#paintNotes();
		const at = this.#part?.steps[step];
		if (text && at) this.#labels.push({ text, grade: judged.grade, wholes: at.wholes + at.durationWholes / 2, born: performance.now() });
	}

	/** Fades everything outside these whole notes; null for no loop. */
	setLoop(span: { from: number; to: number } | null): void {
		this.#loop = span;
	}

	/** Each bar's start, whole notes. */
	get barStarts(): readonly number[] {
		return this.#lane?.measureStarts ?? [];
	}

	/** The step whose note was tapped, or null. */
	stepAt(x: number, y: number): number | null {
		const part = this.#part;
		const layout = this.#layout;
		if (!part || !layout) return null;
		const px = x + this.#cameraX();
		const py = y + this.#offsetY;
		const reach = layout.staffSpacePx * 2.2;
		let best: number | null = null;
		let nearest = reach;
		part.heads.forEach((heads, step) => {
			for (const head of heads) {
				const at = this.#bounds.get(head.id);
				if (!at) continue;
				const distance = Math.hypot(at.x - px, at.y - py);
				if (distance < nearest) {
					nearest = distance;
					best = step;
				}
			}
		});
		return best;
	}

	/** The moment `dx` px to the right of `wholes` on the line. */
	shifted(wholes: number, dx: number): number {
		return this.#lane ? this.#lane.wholesAt(this.#lane.xAt(wholes) + dx) : wholes;
	}

	get endWholes(): number {
		return this.#lane?.endWholes ?? 0;
	}

	/** The start of the bar holding `wholes`, or of one `back` bars earlier. */
	barStart(wholes: number, back = 0): number {
		const starts = this.#lane?.measureStarts ?? [];
		let bar = 0;
		while (bar + 1 < starts.length && starts[bar + 1] <= wholes + 1e-6) bar++;
		return starts[Math.max(0, bar - back)] ?? 0;
	}

	#cameraX(): number {
		return (this.#lane?.xAt(this.#wholes) ?? 0) - this.playheadX;
	}

	#pointX(point: TrailPoint): number {
		return this.#lane!.xAt(point.wholes);
	}

	#pointY(point: TrailPoint): number {
		const head = this.#part!.heads[point.step][point.head];
		const y = (this.#bounds.get(head.id)?.y ?? 0) - (point.offset * this.#layout!.staffSpacePx) / 2;
		// A wildly wrong pitch rides along the stage's edge instead of leaving it.
		const margin = 10;
		return Math.max(this.#offsetY + margin, Math.min(this.#offsetY + this.#height - margin, y));
	}

	/** Draws one frame with the playhead at `wholes`. */
	draw(wholes: number, live: boolean): void {
		this.#wholes = wholes;
		if (!this.#lane || !this.#layout || !this.#renderer || !this.#part) return;
		const camera = this.#cameraX();
		const from = this.#lane.wholesAt(camera - 40);
		const to = this.#lane.wholesAt(camera + this.#width + 40);
		this.#drawBack(camera, from, to);
		this.#drawScore(camera);
		this.#drawFront(camera, from, live);
	}

	#begin(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
		const ctx = canvas.getContext('2d')!;
		ctx.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
		ctx.globalAlpha = 1;
		ctx.clearRect(0, 0, this.#width, this.#height);
		return ctx;
	}

	#drawBack(camera: number, from: number, to: number): void {
		const ctx = this.#begin(this.#canvases.back);
		const part = this.#part!;
		const lane = this.#lane!;
		const ss = this.#layout!.staffSpacePx;
		// Alternate bars are a shade apart, so the scroll reads at a glance.
		ctx.fillStyle = this.#colors.paperAlt;
		for (const measure of this.#layout!.measures) {
			if (measure.staffIndex !== 0 || measure.index % 2 === 0) continue;
			const x = measure.region.x - camera;
			if (x < this.#width && x + measure.region.width > 0) ctx.fillRect(x, 0, measure.region.width, this.#height);
		}

		ctx.save();
		ctx.translate(-camera, -this.#offsetY);
		const height = ss * 1.05;
		const trailFrom = this.#firstPointFrom(from);
		part.steps.forEach((step, index) => {
			const end = step.wholes + step.durationWholes;
			if (end < from || step.wholes > to) return;
			const left = lane.xAt(step.wholes) - ss * 0.6;
			const right = Math.max(left + ss * 1.2, lane.xAt(end) - ss * 0.9);
			const grade = this.#grades.get(index);
			for (const [k, head] of part.heads[index].entries()) {
				const y = this.#bounds.get(head.id)?.y;
				if (y === undefined) continue;
				ctx.beginPath();
				ctx.roundRect(left, y - height / 2, right - left, height, height / 2);
				ctx.fillStyle = this.#colors.accent;
				ctx.globalAlpha = 0.2;
				ctx.fill();
				ctx.globalAlpha = 1;
				// What was sung in tune fills the pill in as it goes by.
				ctx.save();
				ctx.clip();
				ctx.fillStyle = this.#colors.inTune;
				ctx.globalAlpha = 0.4;
				let start: number | null = null;
				let last = 0;
				const flush = () => {
					if (start !== null) ctx.fillRect(start - ss * 0.6, y - height / 2, last - start + ss * 0.6, height);
					start = null;
				};
				for (let i = trailFrom; i < this.#trail.length; i++) {
					const point = this.#trail[i];
					if (point.wholes >= end) break;
					if (point.step !== index) continue;
					if (point.head === k && point.tune === 'inTune') {
						const x = this.#pointX(point);
						if (point.gap) flush();
						start ??= x;
						last = x;
					} else flush();
				}
				flush();
				ctx.restore();
				if (grade === 'miss') {
					ctx.beginPath();
					ctx.roundRect(left, y - height / 2, right - left, height, height / 2);
					ctx.fillStyle = this.#colors.off;
					ctx.globalAlpha = 0.28;
					ctx.fill();
					ctx.globalAlpha = 1;
				}
			}
		});
		ctx.restore();
	}

	#drawScore(camera: number): void {
		const ctx = this.#begin(this.#canvases.score);
		this.#renderer!.setViewport({ x: camera, y: this.#offsetY, width: this.#width, height: this.#height });
		this.#renderer!.drawAll();
		// The printed clef and key have scrolled away: keep a copy pinned.
		if (!this.#pinned(camera)) return;
		const header = this.#header();
		if (!header) return;
		ctx.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
		const fade = ctx.createLinearGradient(header.width, 0, header.width + 28, 0);
		fade.addColorStop(0, this.#colors.paper);
		fade.addColorStop(1, `${this.#colors.paper}00`);
		ctx.fillStyle = fade;
		ctx.fillRect(0, 0, header.width + 28, this.#height);
		ctx.save();
		ctx.beginPath();
		ctx.rect(0, 0, header.width, this.#height);
		ctx.clip();
		header.renderer.setViewport({ x: 0, y: header.top, width: header.width, height: this.#height });
		// `drawAll` clears the whole canvas, so repaint just this one bar.
		header.renderer.redrawMeasure(0);
		ctx.restore();
	}

	/** Whether the printed clef has started to leave the stage. */
	#pinned(camera: number): boolean {
		return camera > this.#layout!.staffSpacePx * 1.6;
	}

	/** The clef and key in force at the left edge, as a one-bar layout. */
	#header(): { renderer: CanvasRenderer; width: number; top: number } | null {
		const { score } = this.#part!;
		const lane = this.#lane!;
		const at = lane.wholesAt(this.#cameraX() + this.#headerEnd);
		let bar = 0;
		while (bar + 1 < lane.measureStarts.length && lane.measureStarts[bar + 1] <= at) bar++;
		const clef = score.clefAt(bar);
		const keyFifths = score.keyFifthsAt(bar);
		const key = `${clef}:${keyFifths}`;
		let header = this.#headers.get(key);
		if (!header) {
			const ss = this.#layout!.staffSpacePx;
			const mini = new this.#engine.Score({ clef, keyFifths, time: score.timeAt(bar) });
			mini.appendNote(mini.appendMeasure(), { pitch: null, value: 'whole', hidden: true });
			const full = this.#engine.layoutScore(mini, { staffSpacePx: ss, paddingPx: ss, header: false });
			// Everything but the time signature, which would read as a change.
			const measure = full.measures[0];
			const isDigit = (op: DrawOp) => op.kind === 'glyph' && /timeSig/i.test(op.glyph);
			const digits = measure.ops.flatMap((op) => (op.kind === 'glyph' && isDigit(op) ? [op.x] : []));
			const width = digits.length > 0 ? Math.min(...digits) - ss * 0.4 : ss * 6;
			const layout = { ...full, measures: [{ ...measure, ops: measure.ops.filter((op) => !isDigit(op)) }] };
			header = { renderer: this.#newRenderer(layout, this.#colors.paper), width, top: full.staffTopY - (this.#layout!.staffTopY - this.#offsetY) };
			this.#headers.set(key, header);
		}
		return header;
	}

	/** Index of the first trail point at or after `wholes`. */
	#firstPointFrom(wholes: number): number {
		let lo = 0;
		let hi = this.#trail.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (this.#trail[mid].wholes < wholes) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	/** Fades the bars outside the loop and marks its ends. */
	#drawLoop(ctx: CanvasRenderingContext2D, camera: number): void {
		const { measures, staffSpacePx: ss } = this.#layout!;
		const { from, to } = this.#loop!;
		const edge = (wholes: number, fallback: number) => {
			const bar = this.barStarts.findIndex((start) => Math.abs(start - wholes) < 1e-6);
			const measure = measures.find((one) => one.staffIndex === 0 && one.index === bar);
			return measure ? measure.region.x - camera : fallback;
		};
		const left = from <= 0 ? -Infinity : edge(from, -Infinity);
		const right = edge(to, Infinity);
		for (const [x, outward] of [
			[left, -1],
			[right, 1]
		]) {
			if (!Number.isFinite(x)) continue;
			ctx.fillStyle = this.#colors.paper;
			ctx.globalAlpha = 0.65;
			if (outward < 0) ctx.fillRect(0, 0, Math.max(0, x), this.#height);
			else if (x < this.#width) ctx.fillRect(Math.max(0, x), 0, this.#width, this.#height);
			ctx.globalAlpha = 1;
			ctx.fillStyle = this.#colors.accent;
			ctx.fillRect(outward < 0 ? x : x - ss * 0.3, 0, ss * 0.3, this.#height);
		}
	}

	#drawFront(camera: number, from: number, live: boolean): void {
		const ctx = this.#begin(this.#canvases.front);
		const now = performance.now();
		const ss = this.#layout!.staffSpacePx;
		const head = this.playheadX;

		ctx.fillStyle = this.#colors.accent;
		ctx.globalAlpha = 0.85;
		ctx.fillRect(head - 1, 0, 2, this.#height);
		ctx.globalAlpha = 1;

		ctx.save();
		if (this.#pinned(camera)) {
			// Keep the trail off the pinned clef and key.
			const left = this.#header()?.width ?? 0;
			ctx.beginPath();
			ctx.rect(left, 0, this.#width - left, this.#height);
			ctx.clip();
		}
		if (this.#loop) this.#drawLoop(ctx, camera);
		ctx.translate(-camera, -this.#offsetY);
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		const first = this.#firstPointFrom(from);
		// A wide soft pass, then a bright core: a glow without `shadowBlur`,
		// which is slow on phones.
		for (const [width, alpha] of [
			[ss * 1.1, 0.2],
			[ss * 0.38, 1]
		]) {
			ctx.lineWidth = width;
			ctx.globalAlpha = alpha;
			let tune: Tune | null = null;
			let x = 0;
			let y = 0;
			for (let i = first; i < this.#trail.length; i++) {
				const point = this.#trail[i];
				const nx = this.#pointX(point);
				const ny = this.#pointY(point);
				const starts = point.gap || i === first;
				if (starts || point.tune !== tune) {
					if (tune !== null) ctx.stroke();
					tune = point.tune;
					ctx.strokeStyle = this.#colors[tune];
					ctx.beginPath();
					if (starts) ctx.moveTo(nx, ny);
					else {
						ctx.moveTo(x, y);
						ctx.lineTo(nx, ny);
					}
				} else ctx.lineTo(nx, ny);
				x = nx;
				y = ny;
			}
			if (tune !== null) ctx.stroke();
		}

		this.#sparks = this.#sparks.filter((spark) => now - spark.born < SPARK_MS);
		ctx.fillStyle = this.#colors.inTune;
		for (const spark of this.#sparks) {
			const age = (now - spark.born) / 1000;
			ctx.globalAlpha = 1 - (now - spark.born) / SPARK_MS;
			ctx.beginPath();
			ctx.arc(spark.x + spark.vx * age, spark.y + spark.vy * age, 2, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.globalAlpha = 1;
		ctx.restore();

		// The voice itself, riding the playhead while it sounds.
		const last = this.#lastVoiced;
		if (live && last && Math.abs(this.#wholes - last.wholes) < 0.25) {
			const y = this.#pointY(last) - this.#offsetY;
			ctx.fillStyle = this.#colors[last.tune];
			ctx.globalAlpha = 0.3;
			ctx.beginPath();
			ctx.arc(head, y, ss * 1.1, 0, Math.PI * 2);
			ctx.fill();
			ctx.globalAlpha = 1;
			ctx.beginPath();
			ctx.arc(head, y, ss * 0.5, 0, Math.PI * 2);
			ctx.fill();
		}

		this.#labels = this.#labels.filter((label) => now - label.born < LABEL_MS);
		ctx.textAlign = 'center';
		ctx.font = `700 ${Math.round(Math.max(14, ss * 1.35))}px ${LABEL_FONT}`;
		const labelY = this.#layout!.staffTopY - this.#offsetY - ss * 3.2;
		for (const label of this.#labels) {
			const age = (now - label.born) / LABEL_MS;
			ctx.globalAlpha = Math.min(1, (1 - age) * 2);
			ctx.fillStyle = gradeInk(label.grade, this.#colors) ?? this.#colors.ink;
			ctx.fillText(label.text, this.#lane!.xAt(label.wholes) - camera, Math.max(18, labelY) - (this.#calm ? 0 : age * ss));
		}
		ctx.globalAlpha = 1;
	}
}
