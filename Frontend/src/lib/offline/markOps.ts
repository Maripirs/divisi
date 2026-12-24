import type { MarkupMark, MarkupMarkPatch } from '$lib/api/pieceMarkup';

/** One markup change waiting to reach the Backend. `seq` orders them; the
 * mark's id is chosen on the device, so a change can be sent again safely
 * when its first answer got lost. */
export type MarkOp = { seq: string; userId: string; pieceId: string; markId: string } & (
	| { type: 'create'; mark: MarkupMark }
	| { type: 'update'; patch: MarkupMarkPatch }
	| { type: 'delete' }
);

/** `marks` with one change made to it. Applying an op the list already
 * reflects changes nothing, so a server list fetched just after a save and
 * the same save still in the queue agree. */
export function applyMarkOp(marks: readonly MarkupMark[], op: MarkOp): MarkupMark[] {
	switch (op.type) {
		case 'create':
			return marks.some((mark) => mark.id === op.markId) ? [...marks] : [...marks, op.mark];
		case 'update':
			return marks.map((mark) => (mark.id === op.markId ? { ...mark, ...op.patch } : mark));
		case 'delete':
			return marks.filter((mark) => mark.id !== op.markId);
	}
}

/** The server's list as it will look once `ops` have landed. Creates only
 * join the list they belong to (same layer, same surface). */
export function withPendingOps(
	marks: readonly MarkupMark[],
	ops: readonly MarkOp[],
	belongs: (mark: MarkupMark) => boolean
): MarkupMark[] {
	return ops.reduce<MarkupMark[]>(
		(list, op) => (op.type === 'create' && !belongs(op.mark) ? list : applyMarkOp(list, op)),
		[...marks]
	);
}

/** What to do with a queued change after the Backend answered `status`
 * (0: no answer at all).
 * - `done`: it landed, or its goal already holds (deleting a mark that is
 *   gone).
 * - `retry`: nobody decided anything (offline, a waking Backend, an expired
 *   session). Keep it and try again later.
 * - `reject`: a real refusal; trying again would get the same answer. */
export function opOutcome(type: MarkOp['type'], status: number): 'done' | 'retry' | 'reject' {
	if (status >= 200 && status < 300) return 'done';
	if (type === 'delete' && status === 404) return 'done';
	if (status === 0 || status === 401 || status === 408 || status === 429 || status >= 500) return 'retry';
	return 'reject';
}
