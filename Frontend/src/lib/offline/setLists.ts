// Saving a set list on the device, so it opens on a stage without wifi: the
// app itself (through the service worker), the page, every PDF and music
// file, the markup, and the list. Kept current each time the list is opened
// online. What the singer draws meanwhile is `markSync`'s business.

import { deLocalizeHref } from '$lib/paraglide/runtime';
import { performable, pieceFileUrl } from '$lib/perform/files';
import type { SetListItemOut, SetListOut } from '$lib/server/backendTypes';
import { FILES_CACHE, PAGES_CACHE } from './caches';
import { dbAll, dbDelete, dbPut } from './db';
import { loadMarks } from './markSync';

export interface SetListData {
	userId: string;
	setList: SetListOut;
	isAdmin: boolean;
	groupName: string;
}

export type SavedSetList = SetListData & { savedAt: string };

const key = (userId: string, setListId: string) => `${userId}:${setListId}`;

export function offlineSupported(): boolean {
	return 'serviceWorker' in navigator && 'caches' in window && 'indexedDB' in window;
}

/** `userId`'s saved lists, by name; everyone's on this device when nobody is
 * known to be signed in. A browser without storage has none. */
export async function savedSetLists(userId?: string): Promise<SavedSetList[]> {
	const all = await dbAll<SavedSetList>('sets').catch(() => []);
	// Two singers sharing a device may both have saved the same list.
	const saved = all.filter(
		(one, i) =>
			(!userId || one.userId === userId) &&
			(userId || all.findIndex(({ setList }) => setList.id === one.setList.id) === i)
	);
	return saved.sort((a, b) => a.setList.name.localeCompare(b.setList.name));
}

/** Every file a list needs, as this device would ask for it. */
export function filesOf(items: readonly SetListItemOut[]): string[] {
	return items.filter(performable).flatMap((item) => [
		...(item.has_pdf ? [pieceFileUrl(item, 'pdf')] : []),
		...(item.has_music ? [pieceFileUrl(item, 'file')] : [])
	]);
}

/** The pages the service worker answers with when there is no network: the
 * list itself, and the index of saved lists. */
function pagesFor(setListId: string): string[] {
	const here = location.pathname;
	const prefix = here.slice(0, here.length - deLocalizeHref(here).length);
	return [`${prefix}/perform`, `${prefix}/perform/${setListId}`];
}

/** Saves (or brings up to date) one list. Throws when any of it can't be
 * had; what is there already stays. `onProgress` counts from 0 to 1. */
export async function saveSetList(data: SetListData, onProgress: (done: number) => void = () => {}): Promise<void> {
	const { setList, userId } = data;
	const files = await caches.open(FILES_CACHE);
	const pages = await caches.open(PAGES_CACHE);
	const steps: (() => Promise<unknown>)[] = [
		saveApp,
		...pagesFor(setList.id).flatMap((page) => [page, `${page}/__data.json`].map((url) => () => fetchInto(pages, url))),
		...filesOf(setList.items).map((url) => async () => {
			if (!(await files.match(url))) await fetchInto(files, url);
		}),
		...setList.items.filter(performable).map(({ piece_id }) => () =>
			Promise.all(
				(['personal', 'group'] as const).flatMap((scope) =>
					(['pdf', 'score'] as const).map((surface) => loadMarks(userId, piece_id, scope, surface))
				)
			)
		)
	];
	let done = 0;
	for (const step of steps) {
		await step();
		onProgress(++done / steps.length);
	}
	const saved: SavedSetList = { ...data, savedAt: new Date().toISOString() };
	await dbPut('sets', key(userId, setList.id), saved);
	await dropUnusedFiles();
	// Asks the browser not to throw it away when the disk fills up.
	void navigator.storage?.persist?.();
}

export async function removeSetList(userId: string, setListId: string): Promise<void> {
	await dbDelete('sets', key(userId, setListId));
	const pages = await caches.open(PAGES_CACHE);
	const [, page] = pagesFor(setListId);
	await Promise.all([pages.delete(page), pages.delete(`${page}/__data.json`)]);
	await dropUnusedFiles();
}

async function dropUnusedFiles(): Promise<void> {
	// Not `savedSetLists`: a failed read must not look like "nothing saved".
	const saved = await dbAll<SavedSetList>('sets');
	const needed = new Set(saved.flatMap(({ setList }) => filesOf(setList.items)));
	const files = await caches.open(FILES_CACHE);
	for (const request of await files.keys()) {
		const { pathname, search } = new URL(request.url);
		if (!needed.has(pathname + search)) await files.delete(request);
	}
}

async function fetchInto(cache: Cache, url: string): Promise<void> {
	const response = await fetch(url, { cache: 'no-store' });
	if (!response.ok || response.redirected) throw new Error(`${url}: ${response.status}`);
	await cache.put(url, response);
}

/** Has the service worker store the app's own code. */
async function saveApp(): Promise<void> {
	const registration = await navigator.serviceWorker.ready;
	// The pages just fetched may belong to a newer release than the running
	// worker does: ask the newest one there is.
	await registration.update().catch(() => {});
	const worker = registration.installing ?? registration.waiting ?? registration.active;
	if (!worker) throw new Error('no service worker');
	await new Promise<void>((resolve, reject) => {
		const channel = new MessageChannel();
		channel.port1.onmessage = ({ data }) => (data === 'saved' ? resolve() : reject(new Error('app not saved')));
		worker.postMessage('save-app', [channel.port2]);
	});
}
