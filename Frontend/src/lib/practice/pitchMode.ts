// Pitch mode's glue between a mic pitch tracker and `PitchSession`: owns the
// mic permission flow and feeds the tracker's frames into the session,
// reporting one immutable snapshot for the UI after every change.
//
// The tracker is injected (`PitchTrackerFactory`) so this file never touches
// getUserMedia or Web Audio. The real one is Slice 6's mic tracker; tests and
// the Playwright fake mic pass their own.

import { PitchSession, type PitchFrame, type PitchSessionSettings, type PitchSessionState, type PitchStep } from './pitchSession';

/** What Pitch mode needs from a mic tracker. `start` asks for the mic (so it
 * must run from a user gesture on iOS Safari) and then calls `onFrame` for
 * every detector reading until `stop`. It rejects with a `MicError`, or any
 * error `micErrorKind` can classify, when the mic cannot be used. */
export interface PitchTracker {
	start(onFrame: (frame: PitchFrame) => void): Promise<void>;
	stop(): void;
}

export type PitchTrackerFactory = () => PitchTracker;

/** How long mic frames stay ignored after a reference tone ends, for the
 * speaker's ring and room echo to die away. */
export const REFERENCE_TAIL_MS = 250;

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

export interface PitchModeState {
	readonly mic: MicStatus;
	readonly session: PitchSessionState;
}

export class PitchModeController<S extends PitchStep = PitchStep> {
	readonly #createTracker: PitchTrackerFactory;
	readonly #onChange: (state: PitchModeState) => void;
	#session: PitchSession<S>;
	#tracker: PitchTracker | null = null;
	#mic: MicStatus = 'prompt';
	#state: PitchModeState;
	/** Bumped on every start / stop so a late resolve from an abandoned start
	 * is ignored. */
	#generation = 0;
	readonly #now: () => number;
	/** Clock time (`#now`) until which mic frames are dropped. */
	#suppressedUntil = -Infinity;

	constructor(
		session: PitchSession<S>,
		createTracker: PitchTrackerFactory,
		onChange: (state: PitchModeState) => void = () => {},
		now: () => number = () => performance.now()
	) {
		this.#session = session;
		this.#createTracker = createTracker;
		this.#onChange = onChange;
		this.#now = now;
		this.#state = { mic: this.#mic, session: session.state };
	}

	get state(): PitchModeState {
		return this.#state;
	}

	get session(): PitchSession<S> {
		return this.#session;
	}

	/** Asks for the mic and starts listening. Safe to call again after a
	 * denial (the singer may have changed the browser setting). */
	async start(): Promise<void> {
		if (this.#mic === 'requesting' || this.#mic === 'listening') return;
		const generation = ++this.#generation;
		const tracker = this.#createTracker();
		this.#tracker = tracker;
		this.#setMic('requesting');
		try {
			await tracker.start((frame) => {
				if (generation !== this.#generation) return;
				if (this.suppressed) return;
				this.#emit(this.#session.update(frame));
			});
		} catch (error) {
			if (generation !== this.#generation) return;
			this.#tracker = null;
			this.#setMic(micErrorKind(error));
			return;
		}
		if (generation !== this.#generation) {
			tracker.stop();
			return;
		}
		this.#setMic('listening');
	}

	/** Stops the tracker and releases the mic. Back to 'prompt' unless the
	 * mic was refused, which stays visible. */
	stop(): void {
		this.#generation++;
		this.#tracker?.stop();
		this.#tracker = null;
		if (this.#mic === 'requesting' || this.#mic === 'listening') this.#setMic('prompt');
	}

	setSettings(settings: Partial<PitchSessionSettings>): void {
		this.#session.setSettings(settings);
	}

	/** Ignores mic frames for the next `ms` (on the injected clock), for a
	 * reference tone the mic would otherwise hear and match: on a phone
	 * speaker the singer would advance without singing. The hold in progress
	 * is dropped too, so after the window the singer holds the full `holdMs`
	 * from scratch. Meanwhile the needle rests idle (no reading). A longer
	 * window already running is kept. */
	suppressFor(ms: number): void {
		this.#suppressedUntil = Math.max(this.#suppressedUntil, this.#now() + Math.max(0, ms));
		this.#emit(this.#session.interrupt());
	}

	/** True while mic frames are being ignored (see `suppressFor`). */
	get suppressed(): boolean {
		return this.#now() < this.#suppressedUntil;
	}

	goTo(stepIndex: number): void {
		this.#emit(this.#session.goTo(stepIndex));
	}

	/** Swaps in a new session (other steps), keeping the mic as it is. */
	setSession(session: PitchSession<S>): void {
		this.#session = session;
		this.#emit(session.state);
	}

	#setMic(mic: MicStatus): void {
		this.#mic = mic;
		this.#emit(this.#session.state);
	}

	#emit(session: PitchSessionState): void {
		if (session === this.#state.session && this.#mic === this.#state.mic) return;
		this.#state = { mic: this.#mic, session };
		this.#onChange(this.#state);
	}
}

/** How far the tuner needle swings either side, in cents. */
export const NEEDLE_RANGE_CENTS = 50;

/** The needle's position from -1 (far flat) to 1 (far sharp), clamped, or
 * null with no usable pitch (the needle rests, dimmed, at centre). */
export function needlePosition(centsOff: number | null, rangeCents = NEEDLE_RANGE_CENTS): number | null {
	if (centsOff === null) return null;
	return Math.max(-1, Math.min(1, centsOff / rangeCents));
}

/** The step the singer just got right, which the UI turns green: the
 * matched step for one frame, and the last step once finished (matching
 * the last step skips 'matched'). Null otherwise. A 'finished' reached by
 * jumping past the end matched nothing, so it is only green when the hold
 * completed (`holdProgress` 1). */
export function matchedStepIndex(state: PitchSessionState): number | null {
	if (state.status === 'matched') return state.stepIndex;
	if (state.status === 'finished' && state.holdProgress >= 1) return state.stepIndex;
	return null;
}
