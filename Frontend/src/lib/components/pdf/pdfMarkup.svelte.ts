// The freehand PDF markup editor: pen strokes, stamps, text annotations, an
// eraser, and a session-local undo stack. It draws on two surfaces: the pdf.js
// pages of `PdfView.svelte` / `PagedPdfView.svelte`, and the engraved score
// (`score/scoreMarkup.svelte.ts`, which passes `scoreSurface`). Everything in
// here works in the coordinates of the surface being drawn on; on a PDF those
// are fractions of the page's rendered *width* (see `PdfView`'s component doc
// comment for why) and are stored as they are, on the score they are anchored
// to the music on the way in and placed on the current layout on the way out.
//
// Changes show at once and are saved through `$lib/offline/markSync`, which
// keeps them on the device until the Backend has them.
//
// A factory that owns every markup `$state` decl plus every CRUD / erase /
// undo / text-editor action, with the component-side values it needs threaded
// in as getter-style deps. Must be called while a component initialises.
//
// The three pure geometry helpers (`strokePathD`, `distanceToSegment`,
// `distanceToStroke`) are plain exported functions, not factory methods, and
// are unit-tested in `pdfMarkup.test.ts` (same pure-fn split as steps 1-2).
// The factory itself is not unit-tested: instantiating it pulls in `$state`,
// the awkward-outside-a-component case step 4 also stayed clear of.

import { onDestroy } from 'svelte';
import type { MarkAnchor, MarkupMark, MarkupMarkPatch, MarkupScope } from '$lib/api/pieceMarkup';
import type { EncodedPoint, PlacedMark, Point } from '$lib/components/score/scoreGeometry';
import { loadMarks, onMarkRejected, queueMarkOp } from '$lib/offline/markSync';
import { m } from '$lib/paraglide/messages';

/** Which layer an armed tool draws into: the caller's own `personal` marks,
 * or the shared `group` (director) layer. Only an owning-group admin can
 * pick `'director'`; it always starts at `'mine'` so an admin never scribbles
 * on the shared layer by accident. */
export type MarkupDrawTarget = 'mine' | 'director';

export type MarkupTool = 'pen' | 'stamp' | 'text' | 'eraser' | 'cue' | null;

type ActiveCueDrag = {
	markId: string;
	pageIndex: number;
	start: [number, number];
	origin: [number, number];
	moved: boolean;
} | null;

// `null` closed; otherwise a brand-new text being written (`markId` unset) or
// an existing text mark being edited.
type TextEditorState = {
	markId?: string;
	pageIndex: number;
	x: number;
	y: number;
	value: string;
	color: string;
	width: number;
	openedAt: number;
} | null;

type ActiveTextDrag = {
	markId: string;
	pageIndex: number;
	start: [number, number];
	origin: [number, number];
	moved: boolean;
} | null;

export const PEN_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#111827'];
export const PEN_WIDTHS = [0.0018, 0.003, 0.005];

export const STAMPS: { type: string; label: () => string }[] = [
	{ type: 'crescendo', label: () => m.markup_stamp_crescendo() },
	{ type: 'diminuendo', label: () => m.markup_stamp_diminuendo() },
	{ type: 'breath', label: () => m.markup_stamp_breath() },
	{ type: 'no-breath', label: () => m.markup_stamp_no_breath() },
	{ type: 'cutoff', label: () => m.markup_stamp_cutoff() },
	{ type: 'fermata', label: () => m.markup_stamp_fermata() },
	{ type: 'tenuto', label: () => m.markup_stamp_tenuto() },
	{ type: 'accent', label: () => m.markup_stamp_accent() },
	{ type: 'staccato', label: () => m.markup_stamp_staccato() },
	{ type: 'phrase-arc', label: () => m.markup_stamp_phrase_arc() }
];

export const MIN_STAMP_SIZE = 0.024;
export const MAX_STAMP_SIZE = 0.08;
export const STAMP_SIZE_STEP = 0.002;
const DEFAULT_STAMP_SIZE = 0.04;

export const MIN_TEXT_SIZE = 0.024;
export const MAX_TEXT_SIZE = 0.08;
export const TEXT_SIZE_STEP = 0.002;
// Coarser than the slider's step: the -/+ buttons on an open editor are for
// quick nudges, not fine tuning.
export const TEXT_SIZE_NUDGE = 0.008;
const DEFAULT_TEXT_SIZE = 0.04;

// Page-width fractions, matching the point-space `pointFromEvent` uses, so
// this stays a sensible hit-test radius at any zoom level.
const ERASE_RADIUS = 0.02;

// Points closer together than this add nothing but size (about a third of a
// pixel on a phone-width page).
const MIN_POINT_GAP = 0.0008;
// How far, in px, a press may wander and still be a tap.
const TAP_SLOP_PX = 10;

const FINGER_DRAWS_KEY = 'divisi.markup.fingerDraws';

/** SVG path `d` for a stroke's point list, rounded off: a curve through the
 * midpoints, with the drawn points as its control points. It never strays
 * further from the pen than the straight segments would, unlike a spline
 * forced through every (slightly jittery) point. */
export function strokePathD(points: readonly Point[]): string {
	if (points.length === 0) return '';
	const [first, ...rest] = points;
	const last = rest.pop();
	let d = `M${first[0]} ${first[1]}`;
	rest.forEach(([x, y], i) => {
		const next = rest[i + 1] ?? last!;
		d += ` Q${x} ${y} ${(x + next[0]) / 2} ${(y + next[1]) / 2}`;
	});
	return last ? `${d} L${last[0]} ${last[1]}` : d;
}

export function distanceToSegment(a: [number, number], b: [number, number], p: [number, number]): number {
	const [ax, ay] = a;
	const [bx, by] = b;
	const [px, py] = p;
	const dx = bx - ax;
	const dy = by - ay;
	const lengthSq = dx * dx + dy * dy;
	const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
	return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function distanceToStroke(points: [number, number][], point: [number, number]): number {
	let min = Infinity;
	for (let i = 0; i < points.length - 1; i++) {
		min = Math.min(min, distanceToSegment(points[i], points[i + 1], point));
	}
	return min;
}

/** F22 cue-point time helpers. A cue stores milliseconds into the reference
 * recording; the edit UI shows/takes plain `m:ss`. Pure and exported so the
 * branch table is unit-testable without the runes factory (same split as the
 * geometry helpers above). */
export function msToMinSec(ms: number): string {
	const total = Math.max(0, Math.round(ms / 1000));
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Parses `m:ss` (seconds 0-59) into milliseconds, or `null` when the string
 * isn't a well-formed timestamp. */
export function parseMinSec(value: string): number | null {
	const match = value.trim().match(/^(\d+):([0-5]?\d)$/);
	if (!match) return null;
	return (Number(match[1]) * 60 + Number(match[2])) * 1000;
}

/** F21 gating, pulled out as a pure fn so the branch matrix is unit-testable
 * without instantiating the runes factory (same split as the geometry
 * helpers above). A `personal` mark is its creator's to move / edit / erase;
 * a `group` (director-layer) mark is only interactive for an owning-group
 * admin who is in annotation mode with the director draw target selected.
 * Everyone else sees the group layer read-only. */
export function markInteractivity(
	scope: MarkupScope,
	ctx: {
		isOwn: boolean;
		isOwningGroupAdmin: boolean;
		annotationMode: boolean;
		drawTarget: MarkupDrawTarget;
	}
): boolean {
	if (scope === 'group') {
		return ctx.isOwningGroupAdmin && ctx.annotationMode && ctx.drawTarget === 'director';
	}
	return ctx.isOwn;
}

/** The scope a newly drawn mark is saved with, given the current draw target. */
export function scopeForDrawTarget(drawTarget: MarkupDrawTarget): MarkupScope {
	return drawTarget === 'director' ? 'group' : 'personal';
}

/** F22 per-mark visibility rule, pulled out as a pure fn so its branch matrix
 * is unit-testable without instantiating the runes factory (same split as
 * `markInteractivity`). A `cue` is gated *only* by `showCues` (the bottom
 * bar's audio source being the reference recording) — never by the mine /
 * director layer toggles, so cue glyphs are always shown in the player for
 * every viewer, members and guests alike. Every other kind still follows its
 * own layer toggle. The caller has already matched the page. */
export function markVisibleOnPage(
	mark: Pick<MarkupMark, 'kind' | 'scope'>,
	ctx: { showMine: boolean; showDirector: boolean; showCues: boolean }
): boolean {
	if (mark.kind === 'cue') return ctx.showCues;
	return mark.scope === 'group' ? ctx.showDirector : ctx.showMine;
}

/** The engraved score as a drawing surface. `section` is the page index's
 * counterpart: which of the piece's score sections. */
export interface MarkupScoreSurface {
	place(mark: MarkupMark, section: number): PlacedMark | null;
	encodePoint(section: number, point: Point): EncodedPoint | null;
	encodeStroke(section: number, points: readonly Point[]): { anchor: MarkAnchor; points: Point[] } | null;
}

type Undoable = { type: 'added'; id: string } | { type: 'erased'; mark: MarkupMark };

export interface PdfMarkupControllerDeps {
	/** Set when drawing on the engraved score rather than PDF pages. */
	scoreSurface?: MarkupScoreSurface;
	/** `pieceId` prop: the real Backend piece id marks are stored against,
	 * `undefined` for a bundled fixture PDF (no real `Piece` row to key marks
	 * to). */
	pieceId: () => string | undefined;
	/** `canMarkup` prop: whether markup is available *at all* (the parent gates
	 * on "logged in + a real Backend piece"). */
	canMarkup: () => boolean;
	/** `currentUserId` prop: tells the current user's own marks apart from a
	 * group's. */
	currentUserId: () => string | undefined;
	/** `showMineMarkup` / `showDirectorMarkup` are the two independent,
	 * session-local visibility toggles, `$bindable` on `PdfView` and two-way-
	 * bound by the parent route. They are additive: both layers can show at
	 * once. Arming annotation mode forces `showMine` on; picking the director
	 * draw target forces `showDirector` on, so the controller needs write
	 * access to both. */
	getShowMine: () => boolean;
	setShowMine: (value: boolean) => void;
	getShowDirector: () => boolean;
	setShowDirector: (value: boolean) => void;
	/** `isOwningGroupAdmin` prop: whether the caller is an admin of this
	 * piece's owning group. Gates the `'director'` draw target and whether
	 * group-layer marks are interactive. Always false for a personal piece,
	 * a non-admin member, or a guest. */
	isOwningGroupAdmin: () => boolean;
	/** `pageAspects[pageIndex] ?? 1.4142`. `pageAspects` is written by pdf.js
	 * (`renderAllPages`, which stays in `PdfView`); the markup geometry only
	 * reads it. */
	aspectFor: (pageIndex: number) => number;
	/** F22: the reference recording's current playhead in ms, or `null` when
	 * no reference player exists yet. Captured when a cue is dropped. */
	getReferencePositionMs: () => number | null;
	/** F22: whether the cue tool may be used — the piece has a reference
	 * recording and the bottom bar's audio source is that recording. Gates
	 * the toolbar button and cue placement. */
	canPlaceCue: () => boolean;
	/** F22: whether the bottom bar's audio source is the reference recording.
	 * Cues are meaningless against "My mix", so they are hidden (not just
	 * un-editable) when this is false. */
	audioSourceIsReference: () => boolean;
	/** F22: tapping an existing cue jumps the reference recording here and
	 * plays. The host owns the reference player, so it does the seek/play. */
	onCueTap: (timeMs: number) => void;
	/** F22: a loader for the group-layer cue glyphs, shown in the player for
	 * every viewer independent of the "Show director markup" toggle and of
	 * `canMarkup` (so guests get them too). Returns the loader fn for a real
	 * group piece that has a reference recording, or `null` for a fixture / a
	 * piece with no reference recording (no cues to show). */
	cueLoader: () => (() => Promise<MarkupMark[]>) | null;
}

export function createPdfMarkupController(deps: PdfMarkupControllerDeps) {
	// One array holds both layers; each mark carries its own `scope`, so
	// `marksForPage` filters to whichever toggles are on and the CRUD paths
	// stay single. Loaded marks of a scope are kept in memory even while
	// their toggle is off (re-enabling shows them again without a refetch).
	let marks = $state<MarkupMark[]>([]);
	// Session bookkeeping, not reactive: the `${pieceId}:<scope>` key whose
	// marks of that scope are currently loaded, one per layer.
	let personalLoadedKey: string | undefined;
	let groupLoadedKey: string | undefined;
	// F22: the `${pieceId}:cues` key whose group cue glyphs are currently
	// loaded into `marks` for the player. Separate from `groupLoadedKey`: cues
	// load unconditionally (not behind "Show director markup"), for guests too.
	let cuesLoadedKey: string | undefined;

	// F12: a master edit-mode toggle separate from which tool is armed. The
	// visibility toggles (in the piece route's Practice Setup drawer) decide
	// whether saved marks are shown at all.
	let annotationMode = $state(false);
	// F21: which layer an armed tool draws into. Only ever `'director'` while
	// annotation mode is on and the caller is an owning-group admin.
	let drawTarget = $state<MarkupDrawTarget>('mine');
	let tool = $state<MarkupTool>(null);
	let penColor = $state(PEN_COLORS[0]);
	let penWidth = $state(PEN_WIDTHS[1]);
	let stampType = $state(STAMPS[0].type);
	let stampSize = $state(DEFAULT_STAMP_SIZE);
	let textSize = $state(DEFAULT_TEXT_SIZE);

	// Both read directly in `PdfMarkupLayer`'s template (the live-stroke
	// preview, the Undo button's disabled state) alongside `activeStroke` /
	// `marks`, so both need to be real `$state` too, not plain bookkeeping.
	let activeStrokePage = $state(-1);
	let activeStroke = $state<[number, number][] | null>(null);
	// What this browser session did, oldest first: undo reverses the last one.
	// Deliberately not persisted/restored across reloads; a session-local
	// stack, same as any ordinary pen-and-paper undo would be.
	let undoStack = $state.raw<Undoable[]>([]);
	let markupError = $state<string | null>(null);
	let textEditor = $state<TextEditorState>(null);
	let activeTextDrag = $state<ActiveTextDrag>(null);
	// F22: an in-progress cue drag, and which cue's mm:ss editor is open in
	// the toolbar. `selectedCueId` only means anything while annotation mode
	// is on and the cue is interactive (see `selectedCue`).
	let activeCueDrag = $state<ActiveCueDrag>(null);
	let selectedCueId = $state<string | null>(null);
	// Bumped on every focus request. `PdfMarkupLayer` owns the text input's ref
	// and re-focuses off an `$effect` that depends on this counter, so the
	// blur-guard re-focus path works without the controller touching the DOM.
	let textEditorFocusRequest = $state(0);

	// The one pointer that is drawing. Everything else on the surface (a
	// resting palm, a second finger) must not add to its stroke.
	let drawing: { pointerId: number; pointerType: string; pageIndex: number; startX: number; startY: number } | null =
		null;
	// Fingers on the surface, for two-finger scrolling while a tool is armed
	// (the browser's own scrolling is off then).
	const fingers = new Map<number, { x: number; y: number }>();
	let fingerScroll: { x: HTMLElement | null; y: HTMLElement | null } | null = null;
	let lastPointerType = '';
	// Whether a finger draws or scrolls while a tool is armed. Fingers draw
	// until a stylus shows up, then they scroll, so a palm leaves no marks.
	// Remembered on the device, and there is a button to switch it back.
	let penSeen = $state(false);
	let fingerDraws = $state(true);
	try {
		const stored = localStorage.getItem(FINGER_DRAWS_KEY);
		penSeen = stored !== null;
		fingerDraws = stored !== 'false';
	} catch {
		// Storage blocked: start from the default.
	}

	function setFingerDraws(value: boolean): void {
		penSeen = true;
		fingerDraws = value;
		try {
			localStorage.setItem(FINGER_DRAWS_KEY, String(value));
		} catch {
			// Storage blocked: holds for this visit only.
		}
	}

	onDestroy(
		onMarkRejected((op, message) => {
			if (op.pieceId !== deps.pieceId()) return;
			markupError = message;
			undoStack = undoStack.filter((entry) => entry.type !== 'added' || entry.id !== op.markId);
			// The page shows something the Backend refused: take a new mark back
			// off, and re-read the layers for a refused change to an old one.
			if (op.type === 'create') marks = marks.filter((mark) => mark.id !== op.markId);
			else {
				personalLoadedKey = undefined;
				groupLoadedKey = undefined;
				syncMarksForVisibility();
			}
		})
	);

	/** Shows a new mark at once and queues it for saving. */
	function addMark(
		fields: Pick<MarkupMark, 'kind'> & Partial<MarkupMark>,
		pageIndex: number,
		scope: MarkupScope = currentScope()
	): MarkupMark | null {
		const pieceId = deps.pieceId();
		const userId = deps.currentUserId();
		if (!pieceId || !userId) return null;
		const mark: MarkupMark = {
			id: crypto.randomUUID(),
			userId,
			pieceId,
			scope,
			pageNumber: fields.anchor ? fields.anchor.measure + 1 : pageIndex + 1,
			color: penColor,
			width: null,
			points: null,
			stampType: null,
			x: null,
			y: null,
			text: null,
			timeMs: null,
			anchor: null,
			createdAt: new Date().toISOString(),
			...fields
		};
		insertMark(mark);
		undoStack = [...undoStack, { type: 'added', id: mark.id }];
		return mark;
	}

	function insertMark(mark: MarkupMark): void {
		const userId = deps.currentUserId();
		if (!userId) return;
		markupError = null;
		marks = [...marks, mark];
		queueMarkOp(userId, mark.pieceId, mark.id, { type: 'create', mark });
	}

	function patchMark(id: string, patch: MarkupMarkPatch): void {
		const pieceId = deps.pieceId();
		const userId = deps.currentUserId();
		if (!pieceId || !userId) return;
		markupError = null;
		marks = marks.map((mark) => (mark.id === id ? { ...mark, ...patch } : mark));
		queueMarkOp(userId, pieceId, id, { type: 'update', patch });
	}

	/** The stored fields for something put at `point`. */
	function positionFields(pageIndex: number, point: Point): Pick<MarkupMark, 'x' | 'y'> & { anchor?: MarkAnchor } | null {
		return deps.scoreSurface ? deps.scoreSurface.encodePoint(pageIndex, point) : { x: point[0], y: point[1] };
	}

	function requestTextEditorFocus(): void {
		textEditorFocusRequest++;
	}

	/** Drives the mark list off `(pieceId, showMine, showDirector)`. `PdfView`
	 * calls this from an `$effect`, so the reactive reads below register as
	 * deps. Loads each layer the first time its toggle turns on and leaves it
	 * cached after; a toggle going off just stops `marksForPage` rendering it. */
	function syncMarksForVisibility(): void {
		const id = deps.pieceId();
		const userId = deps.currentUserId();
		if (!deps.canMarkup() || !id || !userId) {
			marks = [];
			personalLoadedKey = undefined;
			groupLoadedKey = undefined;
			return;
		}
		if (deps.getShowMine()) {
			const key = `${id}:personal`;
			if (personalLoadedKey !== key) {
				personalLoadedKey = key;
				void loadScope(userId, id, 'personal', key);
			}
		}
		if (deps.getShowDirector()) {
			const key = `${id}:group`;
			if (groupLoadedKey !== key) {
				groupLoadedKey = key;
				void loadScope(userId, id, 'group', key);
			}
		}
	}

	async function loadScope(userId: string, id: string, scope: MarkupScope, key: string): Promise<void> {
		try {
			const loaded = await loadMarks(userId, id, scope, deps.scoreSurface ? 'score' : 'pdf');
			const currentKey = scope === 'group' ? groupLoadedKey : personalLoadedKey;
			if (currentKey !== key) return;
			// Swap in just this scope's marks; leave the other layer untouched.
			marks = [...marks.filter((mark) => mark.scope !== scope), ...loaded];
		} catch {
			// A failed load just means no prior marks show yet, not worth a
			// blocking error state on top of the PDF's own; the toolbar still
			// works. Forget the key so the next toggle tries again.
			if (scope === 'group' && groupLoadedKey === key) groupLoadedKey = undefined;
			if (scope === 'personal' && personalLoadedKey === key) personalLoadedKey = undefined;
		}
	}

	/** F22: load the group-layer cue glyphs for the player, independent of the
	 * "Show director markup" toggle and of `canMarkup` (guests included). The
	 * host supplies a `cueLoader` only for a real group piece with a reference
	 * recording; a fixture or a piece without one passes `null` and no cues
	 * load. `PdfView` calls this from an `$effect`.
	 *
	 * Interplay with `loadScope(id, 'group', …)`: if "Show director markup"
	 * later pulls the full group scope, that swap replaces every
	 * `scope === 'group'` mark with the server list (cues included), so there
	 * is no duplication and the cues persist. `loadCues`'s own id `Set` covers
	 * the reverse order (cues already in `marks` when the group scope loads on
	 * top would be filtered by `loadScope`'s replace, then re-added here on the
	 * next `syncCues` only if the key changed — it will not, so no churn). */
	function syncCues(): void {
		const id = deps.pieceId();
		const loader = deps.cueLoader();
		if (!id || !loader) return;
		const key = `${id}:cues`;
		if (cuesLoadedKey === key) return;
		cuesLoadedKey = key;
		void loadCues(loader, key);
	}

	async function loadCues(loader: () => Promise<MarkupMark[]>, key: string): Promise<void> {
		try {
			const loaded = await loader();
			if (cuesLoadedKey !== key) return;
			const have = new Set(marks.map((mark) => mark.id));
			marks = [...marks, ...loaded.filter((cue) => !have.has(cue.id))];
		} catch {
			// Same rationale as `loadScope`: a failed load just means no cues
			// show yet, not worth a blocking error state over the PDF's own.
		}
	}

	// The visibility toggles + admin flag live on the host. When nothing is
	// visible anymore, disarm the master toggle and any in-progress mark (the
	// same cleanup `toggleAnnotationMode` does when turned off directly); and
	// snap the draw target back to `'mine'` whenever `'director'` is no longer
	// allowed. `PdfView` calls this from an `$effect`.
	function syncAnnotationModeWithVisibility(): void {
		if (annotationMode && !deps.getShowMine() && !deps.getShowDirector()) {
			annotationMode = false;
			disarm();
		}
		if (drawTarget === 'director' && !(annotationMode && deps.isOwningGroupAdmin())) {
			drawTarget = 'mine';
			// The cue tool is director-only; clear it the same way `setDrawTarget`
			// does when switching back to "mine".
			if (tool === 'cue') {
				tool = null;
				selectedCueId = null;
				activeCueDrag = null;
			}
		}
	}

	/** The scope an armed tool writes into right now. */
	function currentScope(): MarkupScope {
		return scopeForDrawTarget(drawTarget);
	}

	function marksForPage(pageIndex: number): PlacedMark[] {
		const pageNumber = pageIndex + 1;
		const score = deps.scoreSurface;
		const ctx = {
			showMine: deps.getShowMine(),
			showDirector: deps.getShowDirector(),
			// F22: a cue's timestamp only means anything against the reference
			// recording — hide cues entirely under "My mix" and in score view.
			// A cue is gated *only* by this, never the layer toggles, so cue
			// glyphs are always in the player for members and guests alike.
			showCues: deps.audioSourceIsReference()
		};
		const visible = marks.filter((mark) => markVisibleOnPage(mark, ctx));
		if (score) return visible.flatMap((mark) => score.place(mark, pageIndex) ?? []);
		return visible.filter((mark) => mark.pageNumber === pageNumber);
	}

	function isOwnMark(mark: MarkupMark): boolean {
		return mark.userId === deps.currentUserId();
	}

	/** Whether the caller may move / edit / erase this mark. A `personal` mark
	 * is its creator's; a `group` mark is only interactive for an owning-group
	 * admin whose draw target is the director layer. */
	function isMarkInteractive(mark: MarkupMark): boolean {
		return markInteractivity(mark.scope, {
			isOwn: isOwnMark(mark),
			isOwningGroupAdmin: deps.isOwningGroupAdmin(),
			annotationMode,
			drawTarget
		});
	}

	function sizeForStamp(mark: MarkupMark): number {
		return mark.width ?? DEFAULT_STAMP_SIZE;
	}

	function sizeForText(mark: MarkupMark): number {
		return mark.width ?? DEFAULT_TEXT_SIZE;
	}

	function textHitWidth(mark: MarkupMark): number {
		return Math.max(sizeForText(mark), (mark.text?.length ?? 1) * sizeForText(mark) * 0.54);
	}

	function openTextEditorForCreate(pageIndex: number, point: [number, number]): void {
		textEditor = {
			pageIndex,
			x: point[0],
			y: point[1],
			value: '',
			color: penColor,
			width: textSize,
			openedAt: performance.now()
		};
		requestTextEditorFocus();
	}

	function openTextEditorForMark(mark: PlacedMark, pageIndex: number): void {
		if (mark.kind !== 'text' || !isMarkInteractive(mark) || mark.x === null || mark.y === null) return;
		textEditor = {
			markId: mark.id,
			pageIndex,
			x: mark.x,
			y: mark.y,
			value: mark.text ?? '',
			color: mark.color,
			width: sizeForText(mark),
			openedAt: performance.now()
		};
		requestTextEditorFocus();
	}

	function cancelTextEditor(): void {
		textEditor = null;
	}

	function setTextEditorValue(value: string): void {
		if (textEditor) textEditor.value = value;
	}

	/** A blur within the first moments of opening is almost always a stray
	 * focus steal (a post-tap synthetic mouse event, a layout shift) rather
	 * than the user tabbing away: re-focus instead of committing an empty
	 * field and closing. A genuine blur after that commits as normal. */
	function handleTextEditorBlur(): void {
		if (textEditor && !textEditor.value.trim() && performance.now() - textEditor.openedAt < 400) {
			requestTextEditorFocus();
			return;
		}
		commitTextEditor();
	}

	function commitTextEditor(): void {
		const editor = textEditor;
		if (!editor) return;
		const value = editor.value.trim();
		textEditor = null;
		if (!value) return;
		if (editor.markId) {
			patchMark(editor.markId, { color: editor.color, width: editor.width, text: value });
			return;
		}
		const position = positionFields(editor.pageIndex, [editor.x, editor.y]);
		if (!position) return;
		addMark(
			{ kind: 'text', color: editor.color, width: editor.width, text: value, ...position },
			editor.pageIndex
		);
	}

	/** Nudge the size of the text in the open editor. Live-updates the editor
	 * preview via `textEditorStyle`; `commitTextEditor` persists the new
	 * `width` on blur/Enter. */
	function nudgeTextEditorSize(delta: number): void {
		if (!textEditor) return;
		const next = Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, textEditor.width + delta));
		textEditor.width = next;
		// Keep the tool's default in step too, so the next new text matches the
		// size the user just settled on. Focus stays in the field on its own:
		// the buttons' `pointerdown` preventDefault sees to that.
		if (!textEditor.markId) textSize = next;
	}

	/** The editor's x: drop the mark being edited (or, for a not-yet-saved
	 * text, just close the editor). */
	function deleteTextEditorMark(): void {
		const markId = textEditor?.markId;
		textEditor = null;
		if (markId) eraseMark(markId);
	}

	/** Drops the tool and anything half-done with it. */
	function disarm(): void {
		tool = null;
		cancelDrawing();
		textEditor = null;
		activeTextDrag = null;
		activeCueDrag = null;
		selectedCueId = null;
	}

	function cancelDrawing(): void {
		drawing = null;
		activeStroke = null;
		activeStrokePage = -1;
	}

	function setTool(next: MarkupTool): void {
		tool = tool === next ? null : next;
		cancelDrawing();
		activeTextDrag = null;
		activeCueDrag = null;
		selectedCueId = null;
	}

	/** Flips the master toggle. Arming it turns "Show my markup" on if it was
	 * off (F21). Turning it off also disarms whatever tool was selected, drops
	 * any in-progress stroke, and resets the draw target, otherwise the mode
	 * could come back on already armed or aimed at the shared layer, or a
	 * pointerup after the layer's already unmounted could try to commit a
	 * stroke nobody can see anymore. */
	function toggleAnnotationMode(): void {
		if (!annotationMode && !deps.getShowMine()) deps.setShowMine(true);
		annotationMode = !annotationMode;
		if (!annotationMode) {
			disarm();
			drawTarget = 'mine';
		}
	}

	/** F21: switch which layer an armed tool draws into. `'director'` is a
	 * no-op unless the caller is an owning-group admin; picking it also turns
	 * "Show director markup" on so the admin sees what they are editing.
	 * Picking `'mine'` keeps "Show my markup" on for the same reason. */
	function setDrawTarget(target: MarkupDrawTarget): void {
		if (target === 'director') {
			if (!deps.isOwningGroupAdmin()) return;
			deps.setShowDirector(true);
		} else {
			deps.setShowMine(true);
			// The cue tool is director-only; its button is about to vanish, so
			// disarm it (mirrors what `setTool` resets).
			if (tool === 'cue') {
				tool = null;
				selectedCueId = null;
				activeCueDrag = null;
			}
		}
		drawTarget = target;
	}

	/** Converts a pointer event into surface coordinates. The overlay's
	 * `viewBox` is the surface: one unit wide per page width on a PDF (so both
	 * axes are fractions of the *width*, see `PdfView`'s doc comment), and as
	 * many units as it needs on the score. */
	function pointFromEvent(event: PointerEvent, layer = layerOf(event)): Point | null {
		const rect = layer?.getBoundingClientRect();
		if (!layer || !rect || rect.width === 0) return null;
		const unit = rect.width / layer.viewBox.baseVal.width;
		return [(event.clientX - rect.left) / unit, (event.clientY - rect.top) / unit];
	}

	function layerOf(event: PointerEvent): SVGSVGElement | null {
		const element = event.currentTarget as SVGElement | null;
		return element?.ownerSVGElement ?? (element as SVGSVGElement | null);
	}

	function handleMarkupPointerDown(event: PointerEvent, pageIndex: number): void {
		lastPointerType = event.pointerType;
		if (!deps.canMarkup() || !annotationMode || !tool) return;
		const layer = layerOf(event);
		if (!layer) return;
		if (event.pointerType === 'pen' && !penSeen) setFingerDraws(false);
		if (event.pointerType === 'touch') {
			// The browser scrolls with this finger (see the layer's
			// `touch-action`), or it is a palm: either way, not ours.
			if (!fingerDraws) return;
			layer.setPointerCapture(event.pointerId);
			fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
			if (fingers.size === 2) {
				// A second finger means scroll, not draw: drop what the first
				// one started.
				cancelDrawing();
				fingerScroll = { x: scrollableFrom(layer, 'x'), y: scrollableFrom(layer, 'y') };
			}
			if (fingers.size > 1) return;
		}
		if (drawing || event.button !== 0) return;
		const point = pointFromEvent(event, layer);
		if (!point) return;
		layer.setPointerCapture(event.pointerId);
		drawing = {
			pointerId: event.pointerId,
			pointerType: event.pointerType,
			pageIndex,
			startX: event.clientX,
			startY: event.clientY
		};
		if (tool === 'pen') {
			activeStrokePage = pageIndex;
			activeStroke = [point];
		} else {
			// Suppress the compatibility mouse events a tap fires after
			// `touchend`: one of them lands on this layer and blurs the text
			// field a tap opens, which would commit it empty and close it
			// before anything could be typed.
			event.preventDefault();
		}
	}

	function handleMarkupPointerMove(event: PointerEvent, pageIndex: number): void {
		const finger = fingers.get(event.pointerId);
		if (finger && fingerScroll) {
			// Each finger moves the page by its share, so two moving together
			// carry it exactly along and a pinch leaves it in place.
			const share = 1 / fingers.size;
			if (fingerScroll.x) fingerScroll.x.scrollLeft -= (event.clientX - finger.x) * share;
			if (fingerScroll.y) fingerScroll.y.scrollTop -= (event.clientY - finger.y) * share;
			finger.x = event.clientX;
			finger.y = event.clientY;
			return;
		}
		if (drawing?.pointerId !== event.pointerId || drawing.pageIndex !== pageIndex) return;
		if (tool === 'pen' && activeStroke) {
			const layer = layerOf(event);
			// A stylus reports faster than the screen refreshes; without the
			// in-between points quick curves come out as corners.
			const samples = event.getCoalescedEvents?.() ?? [];
			for (const sample of samples.length > 0 ? samples : [event]) {
				const point = pointFromEvent(sample, layer);
				const last = activeStroke[activeStroke.length - 1];
				if (point && Math.hypot(point[0] - last[0], point[1] - last[1]) >= MIN_POINT_GAP) {
					activeStroke.push(point);
				}
			}
		} else if (tool === 'eraser') {
			const point = pointFromEvent(event);
			if (point) eraseNear(pageIndex, point);
		}
	}

	/** Lifts `event`'s pointer. Returns what it had been drawing, if it was
	 * the one drawing. */
	function releasePointer(event: PointerEvent): typeof drawing {
		fingers.delete(event.pointerId);
		if (fingers.size === 0) fingerScroll = null;
		if (drawing?.pointerId !== event.pointerId) return null;
		const finished = drawing;
		drawing = null;
		return finished;
	}

	function handleMarkupPointerUp(event: PointerEvent): void {
		const finished = releasePointer(event);
		if (!finished) return;
		const { pageIndex } = finished;
		if (tool === 'pen') {
			finishStroke(finished.pointerType !== 'touch');
			return;
		}
		const point = pointFromEvent(event);
		if (!point) return;
		if (tool === 'eraser') {
			eraseNear(pageIndex, point);
			return;
		}
		const wandered = Math.hypot(event.clientX - finished.startX, event.clientY - finished.startY);
		if (wandered > TAP_SLOP_PX) return;
		if (tool === 'stamp') placeStamp(pageIndex, point);
		else if (tool === 'text') openTextEditorForCreate(pageIndex, point);
		else if (tool === 'cue') placeCue(pageIndex, point);
	}

	function handleMarkupPointerCancel(event: PointerEvent): void {
		const finished = releasePointer(event);
		if (!finished) return;
		// The system took the pointer away. What a stylus had drawn was meant;
		// a finger that turned into a system gesture was not.
		if (tool === 'pen' && finished.pointerType === 'pen') finishStroke(false);
		else cancelDrawing();
	}

	function finishStroke(dots: boolean): void {
		const points = activeStroke ? $state.snapshot(activeStroke) : null;
		const pageIndex = activeStrokePage;
		cancelDrawing();
		if (!points) return;
		if (points.length < 2) {
			// The dot of an i, or a staccato: worth keeping from a stylus or a
			// mouse. From a finger it is a stray tap.
			if (!dots) return;
			points.push([points[0][0] + 0.0001, points[0][1]]);
		}
		const fields = deps.scoreSurface ? deps.scoreSurface.encodeStroke(pageIndex, points) : { points };
		if (fields) addMark({ kind: 'stroke', width: penWidth, ...fields }, pageIndex);
	}

	/** Whether the browser must keep its hands off a touch that just started
	 * on the layer. Needed because with fingers left to scroll, the browser
	 * would scroll with the stylus too, and with the palm next to it. */
	function claimsTouch(): boolean {
		return annotationMode && tool !== null && (lastPointerType === 'pen' || drawing !== null);
	}

	function scrollableFrom(start: Element, axis: 'x' | 'y'): HTMLElement | null {
		for (let node = start.parentElement; node; node = node.parentElement) {
			const style = getComputedStyle(node);
			const overflow = axis === 'x' ? style.overflowX : style.overflowY;
			const overflows = axis === 'x' ? node.scrollWidth > node.clientWidth : node.scrollHeight > node.clientHeight;
			if (overflows && (overflow === 'auto' || overflow === 'scroll')) return node;
		}
		return null;
	}

	function placeStamp(pageIndex: number, point: Point): void {
		const position = positionFields(pageIndex, point);
		if (position) addMark({ kind: 'stamp', stampType, width: stampSize, ...position }, pageIndex);
	}

	/** F22: the cue tool is director-layer only. It needs a usable reference
	 * recording (`canPlaceCue`), an owning-group admin caller, and the director
	 * draw target selected. On "mine" the button is simply hidden; there is no
	 * personal-cue path anymore. */
	function cuePlacementAllowed(): boolean {
		return deps.canPlaceCue() && deps.isOwningGroupAdmin() && drawTarget === 'director';
	}

	/** F22: drop a cue at `point`, capturing the reference recording's
	 * current playhead. A null playhead (no reference player yet) saves at
	 * `0`; the mm:ss editor can re-time it afterward. Always saved with
	 * `scope === 'group'` (the director layer is the only place cues live). */
	function placeCue(pageIndex: number, point: Point): void {
		if (!cuePlacementAllowed()) return;
		const created = addMark(
			{
				kind: 'cue',
				x: point[0],
				y: point[1],
				timeMs: Math.max(0, Math.round(deps.getReferencePositionMs() ?? 0))
			},
			pageIndex
		);
		if (created) selectedCueId = created.id;
	}

	/** Whether tapping this cue right now should edit it (annotation mode +
	 * interactive) rather than jump the recording. */
	function cueIsEditable(mark: MarkupMark): boolean {
		return annotationMode && isMarkInteractive(mark);
	}

	function handleCuePointerDown(event: PointerEvent, mark: MarkupMark, pageIndex: number): void {
		if (mark.kind !== 'cue') return;
		// A cue is always its own interaction (play or edit), never a canvas
		// draw underneath it.
		event.stopPropagation();
		if (!cueIsEditable(mark) || mark.x === null || mark.y === null) return;
		event.preventDefault();
		const point = pointFromEvent(event);
		if (!point) return;
		(event.currentTarget as Element).setPointerCapture(event.pointerId);
		activeCueDrag = {
			markId: mark.id,
			pageIndex,
			start: point,
			origin: [mark.x, mark.y],
			moved: false
		};
	}

	function handleCuePointerMove(event: PointerEvent): void {
		const drag = activeCueDrag;
		if (!drag) return;
		event.stopPropagation();
		const point = pointFromEvent(event);
		if (!point) return;
		const nextX = Math.max(0, Math.min(1, drag.origin[0] + point[0] - drag.start[0]));
		const aspect = deps.aspectFor(drag.pageIndex);
		const nextY = Math.max(0, Math.min(aspect, drag.origin[1] + point[1] - drag.start[1]));
		const moved = drag.moved || Math.hypot(nextX - drag.origin[0], nextY - drag.origin[1]) > 0.006;
		activeCueDrag = { ...drag, moved };
		marks = marks.map((candidate) =>
			candidate.id === drag.markId ? { ...candidate, x: nextX, y: nextY } : candidate
		);
	}

	function handleCuePointerUp(event: PointerEvent, mark: MarkupMark): void {
		if (mark.kind !== 'cue') return;
		event.stopPropagation();
		const drag = activeCueDrag;
		if (!drag || drag.markId !== mark.id) {
			// No drag was started: a plain tap.
			if (!cueIsEditable(mark)) deps.onCueTap(mark.timeMs ?? 0);
			else selectedCueId = selectedCueId === mark.id ? null : mark.id;
			return;
		}
		activeCueDrag = null;
		if (!drag.moved) {
			selectedCueId = selectedCueId === mark.id ? null : mark.id;
			return;
		}
		const current = marks.find((candidate) => candidate.id === mark.id) ?? mark;
		if (current.x !== null && current.y !== null) patchMark(current.id, { x: current.x, y: current.y });
	}

	function handleCuePointerCancel(mark: MarkupMark): void {
		const drag = activeCueDrag;
		if (!drag || drag.markId !== mark.id) return;
		activeCueDrag = null;
		marks = marks.map((candidate) =>
			candidate.id === mark.id ? { ...candidate, x: drag.origin[0], y: drag.origin[1] } : candidate
		);
	}

	/** Re-time the cue whose mm:ss editor is open. */
	function setSelectedCueTime(ms: number): void {
		if (selectedCueId) patchMark(selectedCueId, { timeMs: Math.max(0, Math.round(ms)) });
	}

	function deleteSelectedCue(): void {
		const id = selectedCueId;
		selectedCueId = null;
		if (id) eraseMark(id);
	}

	function handleTextPointerDown(event: PointerEvent, mark: PlacedMark, pageIndex: number): void {
		if (!annotationMode || !isMarkInteractive(mark) || mark.x === null || mark.y === null) return;
		lastPointerType = event.pointerType;
		// Another tool is armed: it draws over (or erases) the text.
		if (tool !== null && tool !== 'text') return;
		event.stopPropagation();
		// Keep the post-tap compatibility mouse events from blurring the editor
		// this may open on pointerup.
		event.preventDefault();
		const stored = marks.find((candidate) => candidate.id === mark.id);
		const point = pointFromEvent(event);
		if (!point || !stored || stored.x === null || stored.y === null) return;
		(event.currentTarget as Element).setPointerCapture(event.pointerId);
		textEditor = null;
		// The stored offsets, not the placed position: on the score the two
		// differ by the anchor, which stays put until the drop.
		activeTextDrag = {
			markId: mark.id,
			pageIndex,
			start: point,
			origin: [stored.x, stored.y],
			moved: false
		};
	}

	function handleTextPointerMove(event: PointerEvent): void {
		const drag = activeTextDrag;
		if (!drag) return;
		event.stopPropagation();
		const point = pointFromEvent(event);
		if (!point) return;
		let nextX = drag.origin[0] + point[0] - drag.start[0];
		let nextY = drag.origin[1] + point[1] - drag.start[1];
		if (!deps.scoreSurface) {
			nextX = Math.max(0, Math.min(1, nextX));
			nextY = Math.max(0, Math.min(deps.aspectFor(drag.pageIndex), nextY));
		}
		const moved = drag.moved || Math.hypot(nextX - drag.origin[0], nextY - drag.origin[1]) > 0.006;
		activeTextDrag = { ...drag, moved };
		marks = marks.map((mark) => (mark.id === drag.markId ? { ...mark, x: nextX, y: nextY } : mark));
	}

	function handleTextPointerUp(event: PointerEvent, mark: PlacedMark, pageIndex: number): void {
		const drag = activeTextDrag;
		if (!drag || drag.markId !== mark.id) return;
		event.stopPropagation();
		activeTextDrag = null;
		// `mark` is where it is on screen now, drag included.
		if (!drag.moved) {
			openTextEditorForMark(mark, pageIndex);
			return;
		}
		if (mark.x === null || mark.y === null) return;
		const position = positionFields(pageIndex, [mark.x, mark.y]);
		if (position) patchMark(mark.id, { x: position.x!, y: position.y!, anchor: position.anchor });
		else revertTextDrag(drag);
	}

	function revertTextDrag(drag: NonNullable<ActiveTextDrag>): void {
		marks = marks.map((mark) =>
			mark.id === drag.markId ? { ...mark, x: drag.origin[0], y: drag.origin[1] } : mark
		);
	}

	function handleTextPointerCancel(mark: MarkupMark): void {
		const drag = activeTextDrag;
		if (!drag || drag.markId !== mark.id) return;
		activeTextDrag = null;
		revertTextDrag(drag);
	}

	function eraseNear(pageIndex: number, point: [number, number]): void {
		const hit = marksForPage(pageIndex)
			.filter(isMarkInteractive)
			.find((mark) => {
				if (mark.kind === 'stamp') {
					return (
						mark.x !== null &&
						mark.y !== null &&
						Math.hypot(mark.x - point[0], mark.y - point[1]) < Math.max(ERASE_RADIUS, sizeForStamp(mark) * 0.65)
					);
				}
				if (mark.kind === 'text') {
					return (
						mark.x !== null &&
						mark.y !== null &&
						point[0] >= mark.x - ERASE_RADIUS * 0.5 &&
						point[0] <= mark.x + textHitWidth(mark) + ERASE_RADIUS * 0.5 &&
						point[1] >= mark.y - ERASE_RADIUS * 0.5 &&
						point[1] <= mark.y + sizeForText(mark) * 1.25 + ERASE_RADIUS * 0.5
					);
				}
				const segments = mark.segments ?? (mark.points ? [mark.points] : []);
				return segments.some((points) => distanceToStroke(points, point) < ERASE_RADIUS);
			});
		if (hit) eraseMark(hit.id);
	}

	function removeMark(id: string): void {
		const pieceId = deps.pieceId();
		const userId = deps.currentUserId();
		if (!pieceId || !userId) return;
		markupError = null;
		marks = marks.filter((mark) => mark.id !== id);
		queueMarkOp(userId, pieceId, id, { type: 'delete' });
	}

	/** Removes a mark in a way undo can bring back. */
	function eraseMark(id: string): void {
		const mark = marks.find((candidate) => candidate.id === id);
		if (!mark) return;
		removeMark(id);
		undoStack = [...undoStack, { type: 'erased', mark }];
	}

	function undo(): void {
		const last = undoStack[undoStack.length - 1];
		if (!last) return;
		undoStack = undoStack.slice(0, -1);
		if (last.type === 'erased') insertMark(last.mark);
		else if (marks.some((mark) => mark.id === last.id)) removeMark(last.id);
	}

	function setPenColor(color: string): void {
		penColor = color;
	}
	function setPenWidth(width: number): void {
		penWidth = width;
	}
	function setStampType(type: string): void {
		stampType = type;
	}
	function setStampSize(size: number): void {
		stampSize = size;
	}
	function setTextSize(size: number): void {
		textSize = size;
	}

	return {
		get annotationMode() {
			return annotationMode;
		},
		get drawTarget() {
			return drawTarget;
		},
		/** Whether the "Drawing into" control should be offered at all: an
		 * owning-group admin only. */
		get canDrawDirector() {
			return deps.isOwningGroupAdmin();
		},
		get showMine() {
			return deps.getShowMine();
		},
		get showDirector() {
			return deps.getShowDirector();
		},
		/** F22: whether cue glyphs are on the page right now — the reference
		 * recording is the selected audio source and at least one cue is
		 * loaded. `PdfMarkupLayer` mounts its SVG off this for cue-only viewers
		 * (guests included), independent of `canMarkup` and the layer toggles. */
		get cuesVisible() {
			return deps.audioSourceIsReference() && marks.some((mark) => mark.kind === 'cue');
		},
		/** F22: whether the cue tool should appear. Director-layer only: a
		 * usable reference recording, an owning-group admin caller, and the
		 * director draw target selected. `PdfMarkupPanel` shows/hides the button
		 * off this. */
		get canPlaceCue() {
			return cuePlacementAllowed();
		},
		get selectedCueId() {
			return selectedCueId;
		},
		/** The cue whose mm:ss editor the toolbar should show: a selected cue
		 * that is genuinely editable right now (annotation mode + interactive).
		 * `null` otherwise, so the toolbar row simply isn't rendered. */
		get selectedCue(): MarkupMark | null {
			if (!selectedCueId) return null;
			const mark = marks.find((candidate) => candidate.id === selectedCueId);
			if (!mark || mark.kind !== 'cue' || !cueIsEditable(mark)) return null;
			return mark;
		},
		get tool() {
			return tool;
		},
		get penColor() {
			return penColor;
		},
		get penWidth() {
			return penWidth;
		},
		get stampType() {
			return stampType;
		},
		get stampSize() {
			return stampSize;
		},
		get textSize() {
			return textSize;
		},
		get activeStroke() {
			return activeStroke;
		},
		get activeStrokePage() {
			return activeStrokePage;
		},
		get canUndo() {
			return undoStack.length > 0;
		},
		get penSeen() {
			return penSeen;
		},
		get fingerDraws() {
			return fingerDraws;
		},
		/** The near-black pen would vanish on the score's dark theme, so there it
		 * takes the theme's own ink. A PDF page is always white. */
		inkFor(color: string): string {
			return deps.scoreSurface && color === '#111827' ? 'var(--text)' : color;
		},
		get markupError() {
			return markupError;
		},
		get textEditor() {
			return textEditor;
		},
		get textEditorFocusRequest() {
			return textEditorFocusRequest;
		},
		marksForPage,
		isOwnMark,
		isMarkInteractive,
		sizeForStamp,
		sizeForText,
		textHitWidth,
		openTextEditorForMark,
		cancelTextEditor,
		setTextEditorValue,
		handleTextEditorBlur,
		commitTextEditor,
		nudgeTextEditorSize,
		deleteTextEditorMark,
		setTool,
		toggleAnnotationMode,
		setDrawTarget,
		handleMarkupPointerDown,
		handleMarkupPointerMove,
		handleMarkupPointerUp,
		handleMarkupPointerCancel,
		handleTextPointerDown,
		handleTextPointerMove,
		handleTextPointerUp,
		handleTextPointerCancel,
		handleCuePointerDown,
		handleCuePointerMove,
		handleCuePointerUp,
		handleCuePointerCancel,
		setSelectedCueTime,
		deleteSelectedCue,
		undo,
		setFingerDraws,
		claimsTouch,
		setPenColor,
		setPenWidth,
		setStampType,
		setStampSize,
		setTextSize,
		syncMarksForVisibility,
		syncCues,
		syncAnnotationModeWithVisibility
	};
}

export type PdfMarkupController = ReturnType<typeof createPdfMarkupController>;
