// The mic permission flow for singing practice: what a mic pitch tracker
// must offer, the errors it can fail with, and `MicListener`, which asks for
// the mic and forwards its frames. The sing game (`SingAlongController`)
// builds on it.
//
// The tracker is injected (`PitchTrackerFactory`) so this file never touches
// getUserMedia or Web Audio. The real one is Slice 6's mic tracker; tests and
// the Playwright fake mic pass their own.

import type { PitchFrame } from './pitchSession';

/** What singing practice needs from a mic tracker. `start` asks for the mic (so it
 * must run from a user gesture on iOS Safari) and then calls `onFrame` for
 * every detector reading until `stop`. It rejects with a `MicError`, or any
 * error `micErrorKind` can classify, when the mic cannot be used. */
export interface PitchTracker {
	start(onFrame: (frame: PitchFrame) => void): Promise<void>;
	stop(): void;
	/** How late a frame reports the sound it heard, in ms, as far as the
	 * tracker can tell (the mic track's reported latency plus half the
	 * detection window), or null when it cannot tell. Optional: sing-along
	 * falls back to a constant (see `estimateLatencyMs`). */
	inputLatencyMs?(): number | null;
	/** Whether the started mic still hears: 'ended' once it is gone for good,
	 * 'stalled' when it is there but silenced. Optional: assumed 'ok'. */
	health?(): 'ok' | 'stalled' | 'ended';
}

export type PitchTrackerFactory = () => PitchTracker;

/** 'denied': the singer (or the browser's settings) refused the mic, so
 * asking again will not help until they change it. 'unavailable': no mic,
 * no getUserMedia (an insecure page, an old browser), or the device is busy. */
export type MicErrorKind = 'denied' | 'unavailable';

export class MicError extends Error {
	readonly kind: MicErrorKind;
	constructor(kind: MicErrorKind, message = `Microphone ${kind}`) {
		super(message);
		this.name = 'MicError';
		this.kind = kind;
	}
}

/** Sorts any error from asking for the mic into denied or unavailable, by
 * the DOMException names getUserMedia rejects with. */
export function micErrorKind(error: unknown): MicErrorKind {
	if (error instanceof MicError) return error.kind;
	const name = (error as { name?: unknown } | null)?.name;
	return name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError'
		? 'denied'
		: 'unavailable';
}

/** 'prompt': not asked yet, waiting for the singer to start. 'requesting':
 * the browser's permission prompt is up. 'listening': frames are flowing. */
export type MicStatus = 'prompt' | 'requesting' | 'listening' | MicErrorKind;

/**
 * The mic permission flow on its own: asks a tracker for the mic, reports
 * prompt / requesting / listening / denied / unavailable, and forwards frames
 * only from the current start (a late resolve or frame from an abandoned
 * start is dropped).
 */
export class MicListener {
	readonly #createTracker: PitchTrackerFactory;
	readonly #onStatus: (mic: MicStatus) => void;
	#tracker: PitchTracker | null = null;
	#status: MicStatus = 'prompt';
	/** Bumped on every start / stop so a late resolve from an abandoned start
	 * is ignored. */
	#generation = 0;

	constructor(createTracker: PitchTrackerFactory, onStatus: (mic: MicStatus) => void = () => {}) {
		this.#createTracker = createTracker;
		this.#onStatus = onStatus;
	}

	get status(): MicStatus {
		return this.#status;
	}

	/** The running tracker's own input latency estimate (see
	 * `PitchTracker.inputLatencyMs`), or null when it has none. */
	get inputLatencyMs(): number | null {
		return this.#tracker?.inputLatencyMs?.() ?? null;
	}

	/** Asks for the mic and starts forwarding frames. Resolves true once
	 * listening, false when refused, missing, or stopped meanwhile. A second
	 * call while requesting or listening resolves false and changes nothing.
	 * Safe to call again after a denial (the singer may have changed the
	 * browser setting). */
	async start(onFrame: (frame: PitchFrame) => void): Promise<boolean> {
		if (this.#status === 'requesting' || this.#status === 'listening') return false;
		const generation = ++this.#generation;
		const tracker = this.#createTracker();
		this.#tracker = tracker;
		this.#setStatus('requesting');
		try {
			await tracker.start((frame) => {
				if (generation === this.#generation) onFrame(frame);
			});
		} catch (error) {
			if (generation !== this.#generation) return false;
			this.#tracker = null;
			this.#setStatus(micErrorKind(error));
			return false;
		}
		if (generation !== this.#generation) {
			tracker.stop();
			return false;
		}
		this.#setStatus('listening');
		return true;
	}

	/** Stops the tracker and releases the mic. Back to 'prompt' unless the
	 * mic was refused, which stays visible. */
	stop(): void {
		this.#generation++;
		this.#tracker?.stop();
		this.#tracker = null;
		if (this.#status === 'requesting' || this.#status === 'listening') this.#setStatus('prompt');
	}

	#setStatus(mic: MicStatus): void {
		this.#status = mic;
		this.#onStatus(mic);
	}
}
