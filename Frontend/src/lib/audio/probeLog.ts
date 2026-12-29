/**
 * Dev-only audio probe log, the browser half of `scripts/audio-probe.py`.
 *
 * Hunting "playback sometimes sounds out of tune" (Mac speakers): the probe
 * records the speakers through the mic and measures the tuning, and this
 * module sends it everything the page does meanwhile (clicks, keys,
 * sliders, navigation, every `AudioContext` and `MidiPlayer`, the mic), so
 * the two land on one timeline. Suspects: a second live player or context, a
 * stale context, a sample-rate mismatch, the mic changing the audio route.
 *
 * Active only in `npm run dev` AND after `?probe=1` on any URL (kept in
 * sessionStorage for the tab; `?probe=0` turns it off). Otherwise `probe()`
 * is a no-op and nothing is wrapped, and a production build drops it all
 * (`import.meta.env.DEV` is false there). Events go out in batches to the
 * probe's little HTTP server on 127.0.0.1:8765; if it isn't running they're
 * silently dropped.
 */

const STORAGE_KEY = 'divisi.probe';
const ENDPOINT = 'http://127.0.0.1:8765/event';
const FLUSH_MS = 500;
const HEARTBEAT_MS = 2_000;
// Range inputs fire on every pixel of a drag; about four a second is plenty.
const RANGE_THROTTLE_MS = 250;
// `keepalive` requests are capped at 64 KB in flight, so a batch stays small.
const MAX_BATCH = 200;

let active = false;
let queue: Record<string, unknown>[] = [];

/** True while the probe log is on (dev and opted in). */
export function probeActive(): boolean {
	return active;
}

/** Logs one event. A no-op unless the probe is active, so call sites stay
 * one line. */
export function probe(type: string, details: Record<string, unknown> = {}): void {
	if (!active) return;
	queue.push({ ts: Date.now(), perf: Math.round(performance.now() * 10) / 10, type, ...jsonSafe(details) as object });
}

function flush(): void {
	if (queue.length === 0) return;
	while (queue.length > 0) {
		const batch = queue.slice(0, MAX_BATCH);
		queue = queue.slice(MAX_BATCH);
		try {
			void fetch(ENDPOINT, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(batch),
				keepalive: true
			}).catch(() => {});
		} catch {
			// Dropped: the probe is best effort.
		}
	}
}

/** Reads `?probe=1|0` (stored for the tab) and, in dev when on, installs
 * every hook. Must run before any child route creates a player, so the
 * `AudioContext` wrapper sees it (the root layout's script body). Returns
 * whether the probe is active, so the caller can add its own hooks. */
export function initProbeFromUrl(search: string): boolean {
	if (!import.meta.env.DEV || typeof window === 'undefined') return false;
	if (active) return true;
	const flag = new URLSearchParams(search).get('probe');
	let on = false;
	try {
		if (flag === '1') sessionStorage.setItem(STORAGE_KEY, '1');
		else if (flag === '0') sessionStorage.removeItem(STORAGE_KEY);
		on = sessionStorage.getItem(STORAGE_KEY) === '1';
	} catch {
		on = flag === '1';
	}
	if (!on) return false;
	active = true;
	probe('probe.start', {
		url: location.pathname + location.search,
		userAgent: navigator.userAgent,
		visibility: document.visibilityState
	});
	installDomHooks();
	installConsoleHooks();
	installAudioContextHooks();
	installGetUserMediaHooks();
	setInterval(flush, FLUSH_MS);
	setInterval(heartbeat, HEARTBEAT_MS);
	addEventListener('pagehide', flush);
	return true;
}

// ---- JSON-safe forwarding ------------------------------------------------

function jsonSafe(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
	if (value === null || value === undefined) return value ?? null;
	if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
	if (typeof value === 'string') return value.length > 300 ? value.slice(0, 300) + '...' : value;
	if (typeof value === 'boolean') return value;
	if (typeof value === 'bigint' || typeof value === 'symbol') return String(value);
	if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
	if (value instanceof Error) return { error: value.name, message: value.message, stack: value.stack?.split('\n').slice(0, 4).join(' | ') };
	if (typeof value !== 'object') return String(value);
	if (seen.has(value)) return '[circular]';
	if (depth > 4) return '[deep]';
	seen.add(value);
	if (Array.isArray(value)) return value.slice(0, 30).map((v) => jsonSafe(v, depth + 1, seen));
	if (typeof Element !== 'undefined' && value instanceof Element) return `<${value.tagName.toLowerCase()}>`;
	const out: Record<string, unknown> = {};
	let n = 0;
	for (const key in value) {
		if (n++ >= 30) break;
		try {
			out[key] = jsonSafe((value as Record<string, unknown>)[key], depth + 1, seen);
		} catch {
			out[key] = '[unreadable]';
		}
	}
	return out;
}

// ---- Interactions ----------------------------------------------------------

function describe(el: Element | null): Record<string, unknown> | null {
	const target = el?.closest('button, a, [role], input, select, textarea, summary, label');
	if (!target) return el ? { tag: el.tagName.toLowerCase() } : null;
	const text = (target.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
	const out: Record<string, unknown> = { tag: target.tagName.toLowerCase() };
	const role = target.getAttribute('role');
	const label = target.getAttribute('aria-label');
	const title = target.getAttribute('title');
	const href = target.getAttribute('href');
	if (role) out.role = role;
	if (label) out.label = label;
	if (title) out.title = title;
	if (text) out.text = text;
	if (href) out.href = href;
	return out;
}

function isTextEntry(el: EventTarget | null): boolean {
	if (!(el instanceof HTMLElement)) return false;
	if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true;
	if (!(el instanceof HTMLInputElement)) return false;
	return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file'].includes(el.type);
}

function controlName(el: HTMLInputElement | HTMLSelectElement): string {
	return el.getAttribute('aria-label') || el.name || el.id || el.tagName.toLowerCase();
}

function installDomHooks(): void {
	document.addEventListener('click', (e) => probe('click', describe(e.target as Element | null) ?? {}), true);
	document.addEventListener(
		'keydown',
		(e) => {
			if (isTextEntry(e.target) && !['Enter', 'Escape', ' '].includes(e.key)) return;
			probe('key', { key: e.key, target: (e.target as Element | null)?.tagName?.toLowerCase() ?? null });
		},
		true
	);
	const lastRange = new WeakMap<EventTarget, number>();
	const onControl = (e: Event) => {
		const el = e.target;
		if (el instanceof HTMLSelectElement) {
			if (e.type === 'change') probe('control', { kind: 'select', name: controlName(el), value: el.value });
			return;
		}
		if (!(el instanceof HTMLInputElement)) return;
		if (el.type === 'checkbox' || el.type === 'radio') {
			if (e.type === 'change') probe('control', { kind: el.type, name: controlName(el), value: el.value, checked: el.checked });
			return;
		}
		if (el.type !== 'range') return;
		// Every final value (`change`), and live drags throttled.
		const now = performance.now();
		if (e.type === 'input' && now - (lastRange.get(el) ?? -Infinity) < RANGE_THROTTLE_MS) return;
		lastRange.set(el, now);
		probe('control', { kind: 'range', name: controlName(el), value: el.value, final: e.type === 'change' });
	};
	document.addEventListener('input', onControl, true);
	document.addEventListener('change', onControl, true);
	document.addEventListener('visibilitychange', () => probe('visibility', { state: document.visibilityState }));
	addEventListener('focus', () => probe('window.focus'));
	addEventListener('blur', () => probe('window.blur'));
	addEventListener('error', (e) => probe('page.error', { message: e.message, source: e.filename, line: e.lineno }));
	addEventListener('unhandledrejection', (e) => probe('page.rejection', { reason: e.reason }));
}

function installConsoleHooks(): void {
	for (const method of ['warn', 'error', 'info'] as const) {
		const original = console[method].bind(console);
		console[method] = (...args: unknown[]) => {
			// Only the player's own `[divisi audio]` lines from `info`; every
			// warning and error.
			if (method !== 'info' || (typeof args[0] === 'string' && args[0].startsWith('[divisi'))) {
				probe(`console.${method}`, { args: jsonSafe(args) });
			}
			original(...args);
		};
	}
}

// ---- AudioContext and mic --------------------------------------------------

interface Tracked {
	id: number;
	context: AudioContext;
	lastClock: Clock;
}

/** A matched pair of audio-clock and wall-clock readings, in seconds. */
interface Clock {
	audio: number;
	wall: number;
	/** Rates only compare readings of the same kind: mixing them reads as a
	 * bogus, mismatch-sized jump (the output stamp lags by the latency). */
	stamped: boolean;
}

/** `getOutputTimestamp()` pairs the two clocks at one instant, so it jitters
 * far less than reading `currentTime` (which moves in 128-frame steps) next
 * to `performance.now()`. Falls back to that where it's missing or not yet
 * running. */
function readClock(context: AudioContext): Clock {
	const stamp = context.getOutputTimestamp?.();
	if (stamp?.contextTime && stamp.performanceTime) return { audio: stamp.contextTime, wall: stamp.performanceTime / 1000, stamped: true };
	return { audio: context.currentTime, wall: performance.now() / 1000, stamped: false };
}

const liveContexts = new Set<Tracked>();
let nextContextId = 1;

/** The first stack frame from the app's own source, skipping this module. */
function creatorHint(): string | null {
	const lines = (new Error().stack ?? '').split('\n').slice(1);
	const app = lines.find((l) => l.includes('/src/') && !l.includes('probeLog'));
	const frame = app ?? lines.find((l) => !l.includes('probeLog'));
	return frame ? frame.trim().replace(/^at\s+/, '').replace(/https?:\/\/[^/]+/, '').replace(/\?[^:]*/, '') : null;
}

function contextSnapshot(t: Tracked): Record<string, unknown> {
	return {
		id: t.id,
		state: t.context.state,
		sampleRate: t.context.sampleRate,
		currentTime: Math.round(t.context.currentTime * 1000) / 1000,
		baseLatency: t.context.baseLatency,
		outputLatency: t.context.outputLatency
	};
}

function wrapContextClass(Original: typeof AudioContext): typeof AudioContext {
	return class ProbedAudioContext extends Original {
		constructor(options?: AudioContextOptions) {
			super(options);
			const tracked: Tracked = { id: nextContextId++, context: this, lastClock: readClock(this) };
			liveContexts.add(tracked);
			probe('ctx.create', {
				...contextSnapshot(tracked),
				latencyHint: options?.latencyHint ?? null,
				requestedSampleRate: options?.sampleRate ?? null,
				creator: creatorHint(),
				live: liveContexts.size
			});
			this.addEventListener('statechange', () => {
				if (this.state === 'closed') liveContexts.delete(tracked);
				probe('ctx.state', { ...contextSnapshot(tracked), live: liveContexts.size });
			});
		}

		override async close(): Promise<void> {
			const tracked = [...liveContexts].find((t) => t.context === this);
			probe('ctx.close', { id: tracked?.id ?? null, creator: creatorHint() });
			await super.close();
			if (tracked) liveContexts.delete(tracked);
			probe('ctx.closed', { id: tracked?.id ?? null, live: liveContexts.size });
		}
	};
}

function installAudioContextHooks(): void {
	const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
	if (w.AudioContext) w.AudioContext = wrapContextClass(w.AudioContext);
	if (w.webkitAudioContext) w.webkitAudioContext = wrapContextClass(w.webkitAudioContext);
}

/** Each live context's clock. `rate` is how far the audio clock moved per
 * second of wall clock since the last beat: 1.0 is healthy, off 1.0 (while
 * running both times) means the two disagree, which a sample-rate mismatch
 * would cause (44.1k against 48k reads about 0.92 or 1.09). Null while the
 * context isn't advancing. */
function heartbeat(): void {
	if (liveContexts.size === 0) return;
	const contexts = [...liveContexts].map((t) => {
		const clock = readClock(t.context);
		const dWall = clock.wall - t.lastClock.wall;
		const dAudio = clock.audio - t.lastClock.audio;
		const comparable = clock.stamped === t.lastClock.stamped;
		const rate = comparable && dWall > 0 && dAudio > 0 ? Math.round((dAudio / dWall) * 10_000) / 10_000 : null;
		t.lastClock = clock;
		return { id: t.id, state: t.context.state, sampleRate: t.context.sampleRate, currentTime: Math.round(t.context.currentTime * 1000) / 1000, rate };
	});
	probe('ctx.heartbeat', { live: liveContexts.size, contexts });
}

let nextTrackId = 1;

function installGetUserMediaHooks(): void {
	const media = navigator.mediaDevices;
	if (!media?.getUserMedia) return;
	const original = media.getUserMedia.bind(media);
	media.getUserMedia = async (constraints?: MediaStreamConstraints) => {
		probe('gum.request', { constraints: constraints ?? null, creator: creatorHint() });
		try {
			const stream = await original(constraints);
			const tracks = stream.getTracks().map((track) => {
				const id = nextTrackId++;
				const settings = track.getSettings() as MediaTrackSettings & { latency?: number };
				track.addEventListener('ended', () => probe('gum.track.ended', { track: id, kind: track.kind }));
				track.addEventListener('mute', () => probe('gum.track.mute', { track: id }));
				track.addEventListener('unmute', () => probe('gum.track.unmute', { track: id }));
				const stop = track.stop.bind(track);
				track.stop = () => {
					probe('gum.track.stop', { track: id, kind: track.kind });
					stop();
				};
				return {
					track: id,
					kind: track.kind,
					label: track.label,
					sampleRate: settings.sampleRate ?? null,
					channelCount: settings.channelCount ?? null,
					echoCancellation: settings.echoCancellation ?? null,
					latency: settings.latency ?? null
				};
			});
			probe('gum.ok', { tracks });
			return stream;
		} catch (error) {
			probe('gum.error', { error });
			throw error;
		}
	};
}
