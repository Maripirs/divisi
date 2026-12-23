// A count-in in front of any player: `play()` clicks a bar, then starts the
// music. The sing-along controller drives it like the player itself, so it
// needs to know nothing about count-ins (it only scores once `play` resolves).

import type { SingAlongPlayer } from '../singAlong';

export interface CountIn {
	/** 0 starts the music at once. */
	readonly beats: number;
	/** Real ms per beat, at the current tempo. */
	readonly beatMs: number;
}

/** A bar of the time signature: compound time counts its dotted beats (four
 * in 12/8), and a bar of one or two beats is counted twice. */
export function countInBeats(time: { readonly beats: number; readonly beatType: number }): { beats: number; beatWholes: number } {
	const compound = time.beatType >= 8 && time.beats % 3 === 0 && time.beats > 3;
	const beats = compound ? time.beats / 3 : time.beats;
	return { beats: beats < 3 ? beats * 2 : beats, beatWholes: (compound ? 3 : 1) / time.beatType };
}

export class CountInPlayer implements SingAlongPlayer {
	readonly #player: SingAlongPlayer;
	readonly #countIn: () => CountIn;
	readonly #onBeat: (beat: number, beats: number) => void;
	#endsAt: number | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#cancel: (() => void) | null = null;

	constructor(player: SingAlongPlayer, countIn: () => CountIn, onBeat: (beat: number, beats: number) => void) {
		this.#player = player;
		this.#countIn = countIn;
		this.#onBeat = onBeat;
	}

	/** Real ms left of the count-in, or 0 when none is running. */
	get leadMs(): number {
		return this.#endsAt === null ? 0 : Math.max(0, this.#endsAt - performance.now());
	}

	get positionMs() {
		return this.#player.positionMs;
	}
	get isPlaying() {
		return this.#player.isPlaying;
	}
	get tempoBPM() {
		return this.#player.tempoBPM;
	}
	get baseBPM() {
		return this.#player.baseBPM;
	}
	get duration() {
		return this.#player.duration;
	}
	get outputLatencyMs() {
		return this.#player.outputLatencyMs ?? null;
	}
	unlock() {
		this.#player.unlock?.();
	}

	/** Resolves once the music plays, or without playing when paused first. */
	async play(): Promise<void> {
		this.#stopCounting();
		const { beats, beatMs } = this.#countIn();
		const start = performance.now();
		this.#endsAt = start + beats * beatMs;
		const finished = await new Promise<boolean>((resolve) => {
			this.#cancel = () => resolve(false);
			const tick = (beat: number) => {
				if (beat === beats) return resolve(true);
				this.#onBeat(beat, beats);
				// Timed from the start, so late timers do not add up.
				this.#timer = setTimeout(() => tick(beat + 1), Math.max(0, start + (beat + 1) * beatMs - performance.now()));
			};
			tick(0);
		});
		if (!finished) return;
		this.#cancel = null;
		this.#endsAt = null;
		await this.#player.play();
	}

	pause(): void {
		this.#stopCounting();
		this.#player.pause();
	}

	#stopCounting(): void {
		clearTimeout(this.#timer);
		this.#endsAt = null;
		this.#cancel?.();
		this.#cancel = null;
	}
}
