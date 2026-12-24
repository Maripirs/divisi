// Keeps one microphone open across a game's runs. Every pause ends a scored
// run, and iOS Safari may ask for permission again on each `getUserMedia`, so
// `stop` only stops listening; the mic itself is let go after a short idle
// spell, or at once with `release`.

import type { PitchTracker, PitchTrackerFactory } from '../pitchMode';
import type { PitchFrame } from '../pitchSession';

export const MIC_IDLE_MS = 20_000;

export class HeldMic {
	readonly #create: PitchTrackerFactory;
	readonly #onOpenChange: (open: boolean) => void;
	readonly #onFrame: (frame: PitchFrame) => void;
	readonly #onLost: () => void;
	#tracker: PitchTracker | null = null;
	#opening: Promise<void> | null = null;
	#listener: ((frame: PitchFrame) => void) | null = null;
	#idle: ReturnType<typeof setTimeout> | undefined;
	/** The run listening now. Only it may stop the listening: a start given up
	 * while the mic was opening is cleaned up late, during the next run. */
	#holder: object | null = null;

	/** `onFrame` gets every frame while the mic is open, run or no run.
	 * `onLost`: the mic was taken away during a run (headphones unplugged, a
	 * call), which should pause it. */
	constructor(
		create: PitchTrackerFactory,
		onOpenChange: (open: boolean) => void = () => {},
		onFrame: (frame: PitchFrame) => void = () => {},
		onLost: () => void = () => {}
	) {
		this.#onLost = onLost;
		this.#onFrame = onFrame;
		this.#create = create;
		this.#onOpenChange = onOpenChange;
	}

	/** Hand this to the sing-along controller. */
	readonly createTracker: PitchTrackerFactory = () => {
		const holder = {};
		return {
			start: async (onFrame) => {
				clearTimeout(this.#idle);
				if (this.#tracker?.live?.() === false) this.release();
				this.#holder = holder;
				this.#listener = onFrame;
				await this.#open();
			},
			stop: () => {
				if (this.#holder !== holder) return;
				this.#holder = null;
				this.#listener = null;
				clearTimeout(this.#idle);
				this.#idle = setTimeout(() => this.release(), MIC_IDLE_MS);
			},
			inputLatencyMs: () => this.#tracker?.inputLatencyMs?.() ?? null
		};
	};

	#open(): Promise<void> {
		if (this.#opening) return this.#opening;
		const tracker = this.#create();
		this.#tracker = tracker;
		const opening = tracker
			.start((frame) => {
				this.#onFrame(frame);
				this.#listener?.(frame);
				if (this.#tracker !== tracker || tracker.live?.() !== false) return;
				// Taken away: the next run opens a new one.
				const midRun = this.#listener !== null;
				if (midRun) this.#onLost();
				this.release();
			})
			.then(
				() => {
					if (this.#tracker !== tracker) return;
					this.#onOpenChange(true);
				},
				(error) => {
					if (this.#tracker === tracker) {
						this.#tracker = null;
						this.#opening = null;
					}
					throw error;
				}
			);
		this.#opening = opening;
		return opening;
	}

	/** Turns the microphone off now. */
	release(): void {
		clearTimeout(this.#idle);
		const tracker = this.#tracker;
		this.#tracker = null;
		this.#opening = null;
		this.#listener = null;
		this.#holder = null;
		if (!tracker) return;
		tracker.stop();
		this.#onOpenChange(false);
	}
}
