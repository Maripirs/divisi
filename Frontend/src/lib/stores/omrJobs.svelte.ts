/** Shared state for OMR jobs ("Generate score from PDF"): the Tracks tab's
 * "Reading page N of M" line and the header's done/failed alert
 * (`$lib/components/OmrJobAlerts.svelte`, inside `AppHeader`). `AppHeader`
 * remounts on every navigation, so the job map, the poll timer and the
 * dismissed ids live in this module, not a component.
 *
 * Two sources, both through same-origin proxies that attach the session:
 * - `GET /omr/jobs/{id}` per job still pending or running, every
 *   `POLL_MS`. A job lands here from the Tracks tab (`watch`, seeded from
 *   a library entry's `latest_omr_job`) or from the list below.
 * - `GET /omr/jobs`, the caller's own jobs with piece title, group and
 *   waiting draft, for the alert. Fetched on header mount when stale, and
 *   again whenever a polled job finishes. Only a browser that has seen a
 *   job (`KNOWN_KEY`) asks, so members never send it.
 *
 * Rules (progress text, which jobs alert, when a track may start a job)
 * are in `$lib/omr/jobState.ts`. */
import { browser } from '$app/environment';
import type { OmrJobListItem, OmrJobOut } from '$lib/server/backendTypes';
import { alertJobs, isActive, settled, type OmrJobSnapshot } from '$lib/omr/jobState';

/** Job ids whose alert was dismissed, kept across reloads. */
const SEEN_KEY = 'divisi:omrJobsSeen';
/** Set once this browser has a job to hear about. */
const KNOWN_KEY = 'divisi:omrJobsKnown';
/** Audiveris takes about 50 s a page, so this sees every page tick. */
const POLL_MS = 8_000;
/** A burst of navigations between header pages fetches the list once. */
const STALE_MS = 15_000;

function readStorage(key: string): string | null {
	if (!browser) return null;
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function writeStorage(key: string, value: string | null): void {
	if (!browser) return;
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		// Private mode or quota: dismissals just won't survive a reload.
	}
}

function loadSeen(): string[] {
	try {
		const parsed = JSON.parse(readStorage(SEEN_KEY) ?? '[]') as unknown;
		return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
	} catch {
		return [];
	}
}

const state = $state({
	jobs: {} as Record<string, OmrJobSnapshot>,
	list: [] as OmrJobListItem[],
	seen: loadSeen(),
	/** Bumped each time a polled job reaches done or failed. */
	settledCount: 0,
	now: Date.now()
});

let lastListFetch = 0;
let listInFlight: Promise<void> | null = null;
let pollInFlight = false;
let timer: ReturnType<typeof setInterval> | null = null;

function snapshot(job: OmrJobSnapshot): OmrJobSnapshot {
	const { id, status, error_message, needs_review, pages_done, pages_total } = job;
	return { id, status, error_message, needs_review, pages_done, pages_total };
}

function syncPolling(): void {
	const active = Object.values(state.jobs).some((j) => isActive(j.status));
	if (active && timer === null) {
		timer = setInterval(() => {
			// A hidden tab skips its turn; the next visible tick or nav catches up.
			if (typeof document !== 'undefined' && document.hidden) return;
			void pollActive();
		}, POLL_MS);
	} else if (!active && timer !== null) {
		clearInterval(timer);
		timer = null;
	}
}

async function pollActive(): Promise<void> {
	if (pollInFlight) return;
	pollInFlight = true;
	let anySettled = false;
	try {
		const active = Object.values(state.jobs).filter((j) => isActive(j.status));
		await Promise.all(
			active.map(async ({ id, status: prev }) => {
				try {
					const res = await fetch(`/api/omr/jobs/${id}`);
					if (res.status === 404 || res.status === 401) {
						// Not ours, gone, or signed out: stop polling it.
						delete state.jobs[id];
						return;
					}
					if (!res.ok) return;
					const job = (await res.json()) as OmrJobOut;
					state.jobs[id] = snapshot(job);
					const row = state.list.find((r) => r.id === id);
					if (row) Object.assign(row, snapshot(job), { updated_at: job.updated_at });
					if (settled(prev, job.status)) anySettled = true;
				} catch {
					// Network hiccup: keep the last state, try on the next tick.
				}
			})
		);
	} finally {
		pollInFlight = false;
	}
	if (anySettled) {
		state.settledCount += 1;
		// The list carries the waiting draft id the done alert needs.
		await refetchList();
	}
	syncPolling();
}

async function refetchList(): Promise<void> {
	if (listInFlight) return listInFlight;
	listInFlight = (async () => {
		try {
			const res = await fetch('/api/omr/jobs');
			if (!res.ok) return;
			const list = (await res.json()) as OmrJobListItem[];
			state.list = list;
			state.now = Date.now();
			lastListFetch = state.now;
			for (const row of list) {
				if (isActive(row.status) && !state.jobs[row.id]) state.jobs[row.id] = snapshot(row);
			}
			if (list.length === 0) writeStorage(KNOWN_KEY, null);
			// Drop dismissed ids the Backend no longer returns, so the stored
			// set stays bounded.
			const live = new Set(list.map((j) => j.id));
			const pruned = state.seen.filter((id) => live.has(id));
			if (pruned.length !== state.seen.length) {
				state.seen = pruned;
				writeStorage(SEEN_KEY, JSON.stringify(pruned));
			}
			syncPolling();
		} catch {
			// Keep whatever we had; the next poll or nav tries again.
		} finally {
			listInFlight = null;
		}
	})();
	return listInFlight;
}

function addSeen(ids: string[]): void {
	if (ids.length === 0) return;
	state.seen = [...state.seen, ...ids];
	writeStorage(SEEN_KEY, JSON.stringify(state.seen));
}

export const omrJobs = {
	/** Live state of a job this store knows, else undefined. */
	get(id: string): OmrJobSnapshot | undefined {
		return state.jobs[id];
	},

	/** Counts polled jobs that reached done or failed. The Tracks tab
	 * reloads its data when this moves, to show the new draft. */
	get settledCount(): number {
		return state.settledCount;
	},

	/** The finished jobs the header alert shows. */
	get alerts(): OmrJobListItem[] {
		return alertJobs(state.list, state.seen, state.now);
	},

	/** Start tracking a job seen in page data (a track's `latest_omr_job`).
	 * Fresher page data wins over a stale poll once the job is final. */
	watch(job: OmrJobSnapshot): void {
		if (!browser) return;
		const known = state.jobs[job.id];
		if (!known || (isActive(known.status) && !isActive(job.status))) {
			state.jobs[job.id] = snapshot(job);
		}
		if (isActive(job.status)) writeStorage(KNOWN_KEY, '1');
		syncPolling();
	},

	/** A job was just requested from this browser: let the header fetch
	 * the list on its next mount even if the job ends before any poll saw
	 * it running (a fast failure). */
	expect(): void {
		writeStorage(KNOWN_KEY, '1');
		lastListFetch = 0;
	},

	/** From `OmrJobAlerts` on mount: fetch the list if stale (and this
	 * browser has ever seen a job), and keep the poll timer in step. */
	ensureFresh(): void {
		if (!browser) return;
		if (readStorage(KNOWN_KEY) && Date.now() - lastListFetch > STALE_MS) void refetchList();
		else syncPolling();
	},

	/** Mark these alerts as seen: following one through, or the alert's x. */
	dismiss(ids: string[]): void {
		addSeen(ids.filter((id) => !state.seen.includes(id)));
	}
};
