import { ApiError, jsonInit, makeCall } from './client';

/** Freehand pen strokes, stamps, and text drawn on a piece's PDF pages or its
 * engraved score. Calls
 * `routes/piece/[id]/markup/**`'s authenticated proxy routes, same
 * session-stays-server-side pattern as `$lib/api/annotations.ts`. `x`/`y`/
 * `points` are fractions of the PDF page's own rendered width — see
 * `app.db.models.PieceMarkupMark`'s doc comment for why. */
export type MarkKind = 'stroke' | 'stamp' | 'text' | 'cue';
/** `personal`: the caller's own marks. `group`: the shared director layer on
 * a group-owned piece (any member reads it, any owning-group admin edits it,
 * see Backend B17). */
export type MarkupScope = 'personal' | 'group';

/** Where a mark was drawn: a PDF page, or the engraved score. */
export type MarkupSurface = 'pdf' | 'score';

/** What a mark on the engraved score hangs on. The score reflows with zoom
 * and screen width, so there is no page to pin it to; see
 * `$lib/components/score/scoreGeometry.ts` for how this maps to pixels. */
export interface MarkAnchor {
	/** 0-based measure, in file order. */
	measure: number;
	/** The part whose staff it sits on (a `MixPart` id). */
	staff: string;
	/** How far across the measure, 0-1. */
	fx: number;
	/** A stroke across barlines: its points are `[measure position, y]`. */
	span: boolean;
}

export interface MarkupMark {
	id: string;
	userId: string;
	pieceId: string;
	scope: MarkupScope;
	pageNumber: number;
	kind: MarkKind;
	color: string;
	width: number | null;
	points: [number, number][] | null;
	stampType: string | null;
	x: number | null;
	y: number | null;
	text: string | null;
	/** F22 / Backend B18: milliseconds into the reference recording a
	 * `kind: 'cue'` marker seeks to. `null` for every other kind. */
	timeMs: number | null;
	/** `null` for a mark on a PDF page. When set, `x`/`y`/`points` are
	 * offsets from the anchor rather than page positions. */
	anchor: MarkAnchor | null;
	createdAt: string;
}

interface MarkupMarkResponse {
	id: string;
	user_id: string;
	piece_id: string;
	scope: MarkupScope;
	page_number: number;
	kind: MarkKind;
	color: string;
	width: number | null;
	points: [number, number][] | null;
	stamp_type: string | null;
	x: number | null;
	y: number | null;
	text: string | null;
	time_ms: number | null;
	anchor?: MarkAnchor | null;
	created_at: string;
}

export interface MarkupMarkPatch {
	color?: string;
	width?: number;
	text?: string;
	x?: number;
	y?: number;
	/** F22: re-time a cue. Sent to the Backend as `time_ms`. */
	timeMs?: number;
	anchor?: MarkAnchor;
}

export class MarkupApiError extends ApiError {
	constructor(status: number, message: string) {
		super(status, message);
		this.name = 'MarkupApiError';
	}
}

const call = makeCall(MarkupApiError);

function toMark(body: MarkupMarkResponse): MarkupMark {
	return {
		id: body.id,
		userId: body.user_id,
		pieceId: body.piece_id,
		scope: body.scope,
		pageNumber: body.page_number,
		kind: body.kind,
		color: body.color,
		width: body.width,
		points: body.points,
		stampType: body.stamp_type,
		x: body.x,
		y: body.y,
		text: body.text,
		timeMs: body.time_ms,
		anchor: body.anchor ?? null,
		createdAt: body.created_at
	};
}

export async function fetchMarks(
	pieceId: string,
	scope: MarkupScope,
	surface: MarkupSurface
): Promise<MarkupMark[]> {
	const res = await call(`/piece/${encodeURIComponent(pieceId)}/markup?scope=${scope}&surface=${surface}`);
	const body = (await res.json()) as MarkupMarkResponse[];
	return body.map(toMark);
}

/** F22: the cue subset of a piece's shared `group` (director) markup layer,
 * loaded unconditionally for the PDF player — cue glyphs render for every
 * viewer whenever the reference recording is the audio source, not gated
 * behind the "Show director markup" toggle the rest of that layer sits under.
 * Passing `guestCode` (a group join code) routes the request through the
 * markup proxy's guest branch, so a not-logged-in join-link viewer gets them
 * too (the group's guest token is injected server-side). */
export async function listGroupCues(pieceId: string, guestCode?: string): Promise<MarkupMark[]> {
	const suffix = guestCode ? `&code=${encodeURIComponent(guestCode)}` : '';
	const res = await call(`/piece/${encodeURIComponent(pieceId)}/markup?scope=group${suffix}`);
	const body = (await res.json()) as MarkupMarkResponse[];
	return body.map(toMark).filter((mark) => mark.kind === 'cue');
}

/** Saves a new mark under the id the device gave it. Sending the same one
 * twice is safe: the Backend answers with the mark it already has. */
export async function postMark(mark: MarkupMark): Promise<void> {
	await call(
		`/piece/${encodeURIComponent(mark.pieceId)}/markup`,
		jsonInit('POST', {
			id: mark.id,
			page_number: mark.pageNumber,
			kind: mark.kind,
			color: mark.color,
			scope: mark.scope,
			width: mark.width,
			points: mark.points,
			stamp_type: mark.stampType,
			x: mark.x,
			y: mark.y,
			text: mark.text,
			time_ms: mark.timeMs,
			anchor: mark.anchor
		})
	);
}

export async function updateMark(pieceId: string, markId: string, patch: MarkupMarkPatch): Promise<MarkupMark> {
	const { timeMs, ...rest } = patch;
	const body: Record<string, unknown> = { ...rest };
	if (timeMs !== undefined) body.time_ms = timeMs;
	const res = await call(`/piece/${encodeURIComponent(pieceId)}/markup/${markId}`, jsonInit('PATCH', body));
	return toMark(await res.json());
}

export async function deleteMark(pieceId: string, markId: string): Promise<void> {
	await call(`/piece/${encodeURIComponent(pieceId)}/markup/${markId}`, { method: 'DELETE' });
}
