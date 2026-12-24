// A tiny promise wrapper over one IndexedDB database, shared by the page and
// the service worker (so: no DOM, no app imports).
//
// - `marks`   last known markup per piece and layer, keyed by `marksKey`
// - `outbox`  markup changes the Backend has not confirmed yet, in order
// - `sets`    set lists saved for offline use, keyed `${userId}:${setListId}`
//
// Browsers can refuse IndexedDB (some private windows, a full disk), so every
// caller treats this as best effort: reads fall back, writes may be lost.

const DB_NAME = 'divisi-offline';
const DB_VERSION = 1;

export type StoreName = 'marks' | 'outbox' | 'sets';

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			request.result.createObjectStore('marks');
			request.result.createObjectStore('outbox');
			request.result.createObjectStore('sets');
		};
		request.onsuccess = () => {
			const db = request.result;
			// Safari drops connections of a backgrounded page: reopen next time.
			db.onclose = () => (opening = undefined);
			db.onversionchange = () => {
				db.close();
				opening = undefined;
			};
			resolve(db);
		};
		request.onerror = () => reject(request.error);
	}).catch((error: unknown) => {
		opening = undefined;
		throw error;
	});
	return opening;
}

async function run<T>(
	store: StoreName,
	mode: IDBTransactionMode,
	work: (objects: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
	const db = await open();
	return new Promise<T>((resolve, reject) => {
		const transaction = db.transaction(store, mode);
		const request = work(transaction.objectStore(store));
		transaction.oncomplete = () => resolve(request.result);
		transaction.onabort = () => reject(transaction.error);
		transaction.onerror = () => reject(transaction.error);
	});
}

export function dbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
	return run(store, 'readonly', (objects) => objects.get(key) as IDBRequest<T | undefined>);
}

/** Every value in the store, in key order. */
export function dbAll<T>(store: StoreName): Promise<T[]> {
	return run(store, 'readonly', (objects) => objects.getAll() as IDBRequest<T[]>);
}

export async function dbPut(store: StoreName, key: string, value: unknown): Promise<void> {
	await run(store, 'readwrite', (objects) => objects.put(value, key));
}

export async function dbDelete(store: StoreName, key: string): Promise<void> {
	await run(store, 'readwrite', (objects) => objects.delete(key));
}

export async function dbClear(store: StoreName): Promise<void> {
	await run(store, 'readwrite', (objects) => objects.clear());
}
