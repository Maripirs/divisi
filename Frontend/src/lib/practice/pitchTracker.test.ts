import { describe, expect, it, vi } from 'vitest';
import type { MicTrackerDeps } from './micTracker';
import { MicError } from './pitchMode';
import type { PitchFrame } from './pitchSession';
import { micPitchTracker, toMicError } from './pitchTracker';

function fakeDeps(getUserMedia?: MicTrackerDeps['getUserMedia']) {
	const track = { stop: vi.fn() };
	let pending: ((t: number) => void) | null = null;
	const deps: MicTrackerDeps = {
		getUserMedia: getUserMedia ?? vi.fn(() => Promise.resolve({ getTracks: () => [track] })),
		createAudioContext: () => ({
			sampleRate: 48000,
			createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
			createAnalyser: () => ({
				fftSize: 0,
				getFloatTimeDomainData: (array: Float32Array) => {
					for (let i = 0; i < array.length; i++) array[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000);
				},
				disconnect: vi.fn()
			}),
			close: () => Promise.resolve()
		}),
		requestFrame: (callback) => {
			pending = callback;
			return 1;
		},
		cancelFrame: () => {
			pending = null;
		}
	};
	return {
		deps,
		track,
		frame(t: number) {
			const callback = pending;
			pending = null;
			callback?.(t);
		}
	};
}

describe('micPitchTracker', () => {
	it('forwards readings as pitch frames and releases the mic on stop', async () => {
		const mic = fakeDeps();
		const tracker = micPitchTracker(mic.deps);
		const frames: PitchFrame[] = [];
		await tracker.start((f) => frames.push(f));
		mic.frame(16);
		expect(frames).toHaveLength(1);
		expect(Object.keys(frames[0]).sort()).toEqual(['confidence', 'frequency', 'level', 'timeMs']);
		expect(frames[0].timeMs).toBe(16);
		expect(frames[0].frequency).toBeCloseTo(440, 0);
		tracker.stop();
		expect(mic.track.stop).toHaveBeenCalled();
	});

	it('passes tracker options through, so sing-along can ask for echo cancellation', async () => {
		const mic = fakeDeps();
		const tracker = micPitchTracker(mic.deps, { echoCancellation: true });
		await tracker.start(() => {});
		expect(mic.deps.getUserMedia).toHaveBeenCalledWith({
			audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false }
		});
		tracker.stop();
	});

	it('rejects with MicError denied when permission is refused', async () => {
		const err = Object.assign(new Error('no'), { name: 'NotAllowedError' });
		const tracker = micPitchTracker(fakeDeps(() => Promise.reject(err)).deps);
		await expect(tracker.start(() => {})).rejects.toMatchObject({ name: 'MicError', kind: 'denied' });
	});

	it('rejects with MicError unavailable when no mic exists', async () => {
		const err = Object.assign(new Error('none'), { name: 'NotFoundError' });
		const tracker = micPitchTracker(fakeDeps(() => Promise.reject(err)).deps);
		await expect(tracker.start(() => {})).rejects.toMatchObject({ kind: 'unavailable' });
	});

	it('passes other errors through unchanged', () => {
		const err = Object.assign(new Error('busy'), { name: 'NotReadableError' });
		expect(toMicError(err)).toBe(err);
		const mic = new MicError('denied');
		expect(toMicError(mic)).toBe(mic);
	});
});
