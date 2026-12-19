// The mic tracker Pitch mode uses on the piece page: a thin adapter that
// fits Slice 6's `MicTracker` to the `PitchTracker` shape. `start` takes the
// frame callback and rejects with a `MicError` when the mic is refused or
// missing; any other getUserMedia error passes through unchanged for
// `micErrorKind` to classify.

import { MicTracker, type MicTrackerDeps } from './micTracker';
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
 * insecure page, an old browser) rejects with `MicError('unavailable')`. */
export function micPitchTracker(deps: Partial<MicTrackerDeps> = {}): PitchTracker {
	let tracker: MicTracker | null = null;
	return {
		async start(onFrame) {
			tracker?.stop();
			if (!deps.getUserMedia && !hasMediaDevices()) throw new MicError('unavailable');
			const mic = new MicTracker(
				({ timeMs, frequency, confidence }) => onFrame({ timeMs, frequency, confidence }),
				deps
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
		}
	};
}

export const createPitchTracker: PitchTrackerFactory | null = () => micPitchTracker();
