/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

// Opens saved set lists without a network (`$lib/offline/setLists.ts`), and
// stays out of the way otherwise: nothing is stored until someone saves a
// list, and only requests for what was saved are answered here.

import { build, files, version } from '$service-worker';
import { APP_CACHE_PREFIX, FILES_CACHE, PAGES_CACHE } from '$lib/offline/caches';
import { dbClear } from '$lib/offline/db';

const worker = self as unknown as ServiceWorkerGlobalScope;

const APP_CACHE = `${APP_CACHE_PREFIX}${version}`;
/** The app's code, plus what pdf.js fetches while it runs. Not its character
 * maps: only PDFs in CJK encodings without their own fonts need those. */
const APP_FILE = /^\/(_app\/immutable|pdfjs\/wasm|pdfjs\/standard_fonts)\//;
const APP_FILES = [...build, ...files].filter((file) => APP_FILE.test(file));

/** With a signal but no actual network, a page would otherwise hang for the
 * better part of a minute. */
const PAGE_TIMEOUT_MS = 5000;

async function saveApp(): Promise<void> {
	const cache = await caches.open(APP_CACHE);
	const have = new Set((await cache.keys()).map(({ url }) => new URL(url).pathname));
	await cache.addAll(APP_FILES.filter((file) => !have.has(file)));
}

/** The saved pages name the release's own files, so they go with it. */
async function refreshPages(): Promise<void> {
	const pages = await caches.open(PAGES_CACHE);
	for (const { url } of await pages.keys()) {
		if (url.endsWith('/__data.json')) continue;
		const fresh = await fetch(url, { cache: 'no-store' });
		if (!fresh.ok || fresh.redirected) throw new Error(`${url}: ${fresh.status}`);
		await pages.put(url, fresh);
	}
}

async function appWasSaved(): Promise<boolean> {
	return (await caches.keys()).some((name) => name.startsWith(APP_CACHE_PREFIX));
}

worker.addEventListener('install', (event) => {
	// A new release: fetch its code along, or the saved lists would be left
	// with an app that no longer exists. Failing that, the old one stays.
	event.waitUntil(
		appWasSaved().then(async (saved) => {
			if (!saved) return;
			await saveApp();
			await refreshPages();
		})
	);
});

worker.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const name of await caches.keys()) {
				if (name.startsWith(APP_CACHE_PREFIX) && name !== APP_CACHE) await caches.delete(name);
			}
			await worker.clients.claim();
		})()
	);
});

worker.addEventListener('message', (event) => {
	if (event.data !== 'save-app') return;
	const [port] = event.ports;
	event.waitUntil(
		saveApp().then(
			() => port?.postMessage('saved'),
			() => port?.postMessage('failed')
		)
	);
});

worker.addEventListener('fetch', (event) => {
	const { request } = event;
	const url = new URL(request.url);
	if (url.origin !== location.origin) return;

	if (request.method === 'POST' && url.pathname === '/logout') {
		// Whoever uses this device next must not find the last singer's scores.
		// The outbox stays: unsent drawings are theirs to send next time.
		event.waitUntil(
			Promise.allSettled([caches.delete(PAGES_CACHE), caches.delete(FILES_CACHE), dbClear('sets'), dbClear('marks')])
		);
		return;
	}
	if (request.method !== 'GET') return;

	// A piece file is only ever saved, and only safe to answer from the
	// device, under a URL that names its version.
	const versionedFile = url.searchParams.has('v') && /^\/piece\/[^/]+\/(pdf|file)$/.test(url.pathname);
	if (versionedFile || APP_FILE.test(url.pathname)) {
		event.respondWith(caches.match(request).then((saved) => saved ?? fetch(request)));
	} else if (request.mode === 'navigate' || url.pathname.endsWith('/__data.json')) {
		if (/^(\/es)?\/perform(\/|$)/.test(url.pathname)) event.respondWith(performPage(request, url));
		else if (request.mode === 'navigate') event.respondWith(otherPage(request, url));
	}
});

/** A page of the performance view: fresh if the network answers in time,
 * else as saved. */
async function performPage(request: Request, url: URL): Promise<Response> {
	const saved = await caches.match(url.pathname, { cacheName: PAGES_CACHE });
	if (!saved) return request.mode === 'navigate' ? otherPage(request, url) : fetch(request);
	try {
		const answer = await Promise.race([
			fetch(request),
			new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), PAGE_TIMEOUT_MS))
		]);
		return answer.status >= 500 ? saved : answer;
	} catch {
		return saved;
	}
}

/** Any other page can't be shown offline; the saved lists can. */
async function otherPage(request: Request, url: URL): Promise<Response> {
	try {
		return await fetch(request);
	} catch (error) {
		const index = `${url.pathname.startsWith('/es/') ? '/es' : ''}/perform`;
		if (url.pathname !== index && (await caches.match(index, { cacheName: PAGES_CACHE }))) {
			return Response.redirect(index);
		}
		throw error;
	}
}
