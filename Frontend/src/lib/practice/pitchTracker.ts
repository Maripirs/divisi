// The mic tracker Pitch mode uses on the piece page: a thin adapter that
// fits Slice 6's `MicTracker` to the `PitchTracker` shape. `start` takes the
// frame callback and rejects with a `MicError` when the mic is refused or
// missing; any other getUserMedia error passes through unchanged for
// `micErrorKind` to classify.

import { MicTracker, type MicTrackerDeps, type MicTrackerOptions } from './micTracker';
import { MicError, type PitchTracker, type PitchTrackerFactory } from './pitchMode';

/** Maps a getUserMedia rejection to a `MicError` where the kind is clear. */
export function toMicError(error: unknown): unknown {
	if (error instanceof MicError) return error;
	const name = (error as { name?: unknown } | null)?.name;
	if (name === 'NotAllowedError') return new MicError('denied');
	if (name === 'NotFoundError') return new MicError('unavailable');
	return error;
}

function hasMediaDevices(): boolean {
	return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

/** Builds a `PitchTracker` over `MicTracker`. `deps` is for tests; with no
 * `getUserMedia` given, a browser without `navigator.mediaDevices` (an
 * insecure page, an old browser) rejects with `MicError('unavailable')`.
 * `options` go to the `MicTracker` as they are (echo cancellation, ...). */
export function micPitchTracker(deps: Partial<MicTrackerDeps> = {}, options: MicTrackerOptions = {}): PitchTracker {
	let tracker: MicTracker | null = null;
	return {
		async start(onFrame) {
			tracker?.stop();
			if (!deps.getUserMedia && !hasMediaDevices()) throw new MicError('unavailable');
			const mic = new MicTracker(
				({ timeMs, frequency, confidence, level }) => onFrame({ timeMs, frequency, confidence, level }),
				deps,
				options
			);
			tracker = mic;
			try {
				await mic.start();
			} catch (error) {
				mic.stop();
				if (tracker === mic) tracker = null;
				throw toMicError(error);
			}
		},
		stop() {
			tracker?.stop();
			tracker = null;
		},
		inputLatencyMs() {
			return tracker?.inputLatencyMs ?? null;
		},
		health() {
			return tracker?.health ?? 'ok';
		}
	};
}

/** Wait for note's tracker: the mic as it is, no echo cancellation (the
 * reference tone and the mic never overlap there, see `suppressFor`). */
export const createPitchTracker: PitchTrackerFactory | null = () => micPitchTracker();

/** The sing game's tracker: the singer's own part plays while the mic listens,
 * so echo cancellation keeps a speaker's guide part from being scored as
 * sung. Headphones still give the fairest score. */
export const createSingAlongTracker: PitchTrackerFactory = () => micPitchTracker({}, { echoCancellation: true });
