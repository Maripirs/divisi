// Saves markup on the device first and sends it to the Backend behind that,
// so a stroke is never lost to bad wifi, a sleeping Backend, or a closed tab.
//
// Every change becomes a `MarkOp` in an outbox (IndexedDB, mirrored in
// memory) and is sent in order, one at a time. While the Backend can't be
// reached the queue just waits: it is retried when the browser comes back
// online, when the tab is shown again, and on a slow timer.

import { get, writable } from 'svelte/store';
import {
	MarkupApiError,
	deleteMark,
	fetchMarks,
	postMark,
	updateMark,
	type MarkupMark,
	type MarkupMarkPatch,
	type MarkupScope,
	type MarkupSurface
} from '$lib/api/pieceMarkup';
import { dbAll, dbDelete, dbGet, dbPut } from './db';
import { applyMarkOp, opOutcome, withPendingOps, type MarkOp } from './markOps';

const RETRY_MS = 15_000;
const SAVED_COPY_AFTER_MS = 5_000;

/** How many changes have not reached the Backend yet, and whether the last
 * attempt got no answer (as opposed to simply being under way). */
export const markSyncStatus = writable<{ pending: number; stalled: boolean }>({ pending: 0, stalled: false });

let outbox: MarkOp[] = [];
let loading: Promise<void> | undefined;
let flushing = false;
let currentUser: string | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let counter = 0;
/** Changes known to be in IndexedDB. One that is gone from there again was
 * sent by another tab. */
const stored = new Set<string>();
const rejectionListeners = new Set<(op: MarkOp, message: string) => void>();

function mine(): MarkOp[] {
	return outbox.filter((op) => op.userId === currentUser);
}

function publish(stalled = get(markSyncStatus).stalled): void {
	const pending = mine().length;
	markSyncStatus.set({ pending, stalled: stalled && pending > 0 });
}

/** Sorts after every earlier key, across reloads too. */
function nextSeq(): string {
	return `${String(Date.now()).padStart(15, '0')}-${String(counter++).padStart(6, '0')}`;
}

/** Starts syncing `userId`'s changes, picking up any left from earlier. */
export function startMarkSync(userId: string): Promise<void> {
	const switched = currentUser !== userId;
	currentUser = userId;
	if (!loading) {
		loading = dbAll<MarkOp>('outbox').then(
			(saved) => {
				const known = new Set(outbox.map((op) => op.seq));
				for (const op of saved) stored.add(op.seq);
				outbox = [...saved.filter((op) => !known.has(op.seq)), ...outbox];
			},
			() => {
				// No IndexedDB: the queue still works for as long as the tab lives.
			}
		);
		window.addEventListener('online', () => void flush());
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') void flush();
		});
	}
	return loading.then(() => {
		publish();
		if (switched) void flush();
	});
}

/** Hear about changes the Backend refused for good. Returns an unsubscribe. */
export function onMarkRejected(listener: (op: MarkOp, message: string) => void): () => void {
	rejectionListeners.add(listener);
	return () => rejectionListeners.delete(listener);
}

type NewOp =
	| { type: 'create'; mark: MarkupMark }
	| { type: 'update'; patch: MarkupMarkPatch }
	| { type: 'delete' };

/** Queue one change and start sending. The caller shows it straight away. */
export function queueMarkOp(userId: string, pieceId: string, markId: string, change: NewOp): void {
	const op: MarkOp = { seq: nextSeq(), userId, pieceId, markId, ...change };
	outbox.push(op);
	publish();
	void dbPut('outbox', op.seq, op).then(
		() => stored.add(op.seq),
		() => {}
	);
	void startMarkSync(userId).then(flush);
}

function giveUpAfter(ms: number): Promise<never> {
	return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

export function marksKey(userId: string, pieceId: string, scope: MarkupScope, surface: MarkupSurface): string {
	return `${userId}:${pieceId}:${scope}:${surface}`;
}

/** One layer of a piece's marks: from the Backend when it answers, else the
 * copy kept on this device, with unsent changes applied either way. Throws
 * only when neither source has anything to offer. */
export async function loadMarks(
	userId: string,
	pieceId: string,
	scope: MarkupScope,
	surface: MarkupSurface
): Promise<MarkupMark[]> {
	await startMarkSync(userId);
	const key = marksKey(userId, pieceId, scope, surface);
	// Snapshot first: a change confirmed while the list is on its way may or
	// may not be in the answer, and applying it twice is harmless.
	const before = mine();
	let marks: MarkupMark[];
	const saved = await dbGet<MarkupMark[]>('marks', key).catch(() => undefined);
	const fetched = fetchMarks(pieceId, scope, surface).then((fresh) => {
		void dbPut('marks', key, fresh).catch(() => {});
		return fresh;
	});
	try {
		// With a copy at hand, don't make the singer wait out a dead network.
		marks = await (saved ? Promise.race([fetched, giveUpAfter(SAVED_COPY_AFTER_MS)]) : fetched);
	} catch (error) {
		if (!saved && !before.some((op) => op.pieceId === pieceId)) throw error;
		marks = saved ?? [];
	}
	const known = new Set(before.map((op) => op.seq));
	const ops = [...before, ...mine().filter((op) => !known.has(op.seq))].filter((op) => op.pieceId === pieceId);
	return withPendingOps(marks, ops, (mark) => mark.scope === scope && surfaceOf(mark) === surface);
}

export function surfaceOf(mark: Pick<MarkupMark, 'anchor'>): MarkupSurface {
	return mark.anchor ? 'score' : 'pdf';
}

async function send(op: MarkOp): Promise<{ status: number; message: string }> {
	try {
		if (op.type === 'create') await postMark(op.mark);
		else if (op.type === 'update') await updateMark(op.pieceId, op.markId, op.patch);
		else await deleteMark(op.pieceId, op.markId);
		return { status: 200, message: '' };
	} catch (error) {
		return error instanceof MarkupApiError
			? { status: error.status, message: error.message }
			: { status: 0, message: '' };
	}
}

/** Keeps the device's copy in step with a change the Backend accepted, so
 * going offline later still shows it. */
async function rememberLanded(op: MarkOp): Promise<void> {
	for (const scope of ['personal', 'group'] as const) {
		for (const surface of ['pdf', 'score'] as const) {
			if (op.type === 'create' && (op.mark.scope !== scope || surfaceOf(op.mark) !== surface)) continue;
			const key = marksKey(op.userId, op.pieceId, scope, surface);
			const saved = await dbGet<MarkupMark[]>('marks', key);
			if (saved) await dbPut('marks', key, applyMarkOp(saved, op));
		}
	}
}

/** Whether another tab got to this change first. Sending it again could bring
 * back a mark erased since. */
async function sentElsewhere(op: MarkOp): Promise<boolean> {
	if (!stored.has(op.seq)) return false;
	return dbGet('outbox', op.seq).then(
		(found) => found === undefined,
		() => false
	);
}

/** One tab sends at a time, where the browser can arrange that. */
async function flush(): Promise<void> {
	if (flushing) return;
	flushing = true;
	try {
		if (navigator.locks) await navigator.locks.request('divisi-mark-sync', sendQueue);
		else await sendQueue();
	} finally {
		flushing = false;
	}
}

async function sendQueue(): Promise<void> {
	if (retryTimer !== undefined) clearTimeout(retryTimer);
	retryTimer = undefined;
	for (let op = mine()[0]; op; op = mine()[0]) {
		const sent = op;
		if (await sentElsewhere(sent)) {
			outbox = outbox.filter((other) => other !== sent);
			publish(false);
			continue;
		}
		const { status, message } = await send(sent);
		const outcome = opOutcome(sent.type, status);
		if (outcome === 'retry') {
			publish(true);
			retryTimer = setTimeout(() => void flush(), RETRY_MS);
			return;
		}
		if (outcome === 'done') await rememberLanded(sent).catch(() => {});
		outbox = outbox.filter((other) => other !== sent);
		await dbDelete('outbox', sent.seq).catch(() => {});
		publish(false);
		if (outcome === 'reject') for (const listener of rejectionListeners) listener(sent, message);
	}
}
