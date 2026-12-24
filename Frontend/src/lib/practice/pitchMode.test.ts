import { describe, expect, it } from 'vitest';
import { midiToFrequency } from '$lib/audio/pitch/notes';
import type { PitchFrame } from './pitchSession';
import { MicError, MicListener, micErrorKind, type MicStatus, type PitchTracker } from './pitchMode';

/** A tracker the test drives by hand: `emit` sends a frame, and `start`
 * resolves or rejects as told. */
function fakeTracker(fail?: unknown) {
	let onFrame: ((frame: PitchFrame) => void) | null = null;
	let stopped = 0;
	const tracker: PitchTracker = {
		async start(cb) {
			if (fail) throw fail;
			onFrame = cb;
		},
		stop() {
			stopped++;
			onFrame = null;
		}
	};
	return {
		tracker,
		emit: (frame: PitchFrame) => onFrame?.(frame),
		get stopped() {
			return stopped;
		}
	};
}

function sung(timeMs: number, midi: number): PitchFrame {
	return { timeMs, frequency: midiToFrequency(midi), confidence: 0.95 };
}

function setup(fail?: unknown) {
	const fake = fakeTracker(fail);
	const seen: MicStatus[] = [];
	const frames: PitchFrame[] = [];
	const listener = new MicListener(() => fake.tracker, (mic) => seen.push(mic));
	const start = () => listener.start((frame) => frames.push(frame));
	return { fake, seen, frames, listener, start };
}

describe('micErrorKind', () => {
	it('sorts getUserMedia errors into denied and unavailable', () => {
		expect(micErrorKind({ name: 'NotAllowedError' })).toBe('denied');
		expect(micErrorKind({ name: 'SecurityError' })).toBe('denied');
		expect(micErrorKind({ name: 'NotFoundError' })).toBe('unavailable');
		expect(micErrorKind({ name: 'NotReadableError' })).toBe('unavailable');
		expect(micErrorKind(new TypeError('no getUserMedia'))).toBe('unavailable');
		expect(micErrorKind(new MicError('denied'))).toBe('denied');
		expect(micErrorKind(null)).toBe('unavailable');
	});
});

describe('MicListener permission flow', () => {
	it('starts in prompt, then requesting, then listening', async () => {
		const { listener, seen, start } = setup();
		expect(listener.status).toBe('prompt');
		const started = start();
		expect(listener.status).toBe('requesting');
		expect(await started).toBe(true);
		expect(listener.status).toBe('listening');
		expect(seen).toEqual(['requesting', 'listening']);
	});

	it('reports a refused mic as denied', async () => {
		const { listener, start } = setup({ name: 'NotAllowedError' });
		expect(await start()).toBe(false);
		expect(listener.status).toBe('denied');
	});

	it('reports a missing mic as unavailable', async () => {
		const { listener, start } = setup(new MicError('unavailable'));
		await start();
		expect(listener.status).toBe('unavailable');
	});

	it('stop releases the tracker and goes back to prompt', async () => {
		const { listener, fake, start } = setup();
		await start();
		listener.stop();
		expect(fake.stopped).toBe(1);
		expect(listener.status).toBe('prompt');
	});

	it('a start abandoned by stop does not come back to life', async () => {
		const { listener, fake, start } = setup();
		const started = start();
		listener.stop();
		expect(await started).toBe(false);
		expect(listener.status).toBe('prompt');
		expect(fake.stopped).toBe(2);
	});
});

describe('MicListener frames', () => {
	it('forwards frames while listening', async () => {
		const { fake, frames, start } = setup();
		await start();
		fake.emit(sung(0, 60));
		fake.emit(sung(20, 62));
		expect(frames.map((frame) => frame.timeMs)).toEqual([0, 20]);
	});

	it('ignores frames after stop', async () => {
		const { listener, fake, frames, start } = setup();
		let late: ((f: PitchFrame) => void) | null = null;
		fake.tracker.start = async (cb) => {
			late = cb;
		};
		await start();
		listener.stop();
		late!(sung(0, 60));
		expect(frames).toEqual([]);
	});
});
