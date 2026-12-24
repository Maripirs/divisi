import { describe, expect, it, vi } from 'vitest';
import { MicTracker, midiNoteName, RUMBLE_CUTOFF_HZ, type MicReading, type MicTrackerDeps } from './micTracker';

const SAMPLE_RATE = 48000;

/** A fake mic: a stream whose tracks record stop(), an AudioContext whose
 * analyser serves a synthetic signal, and a manual frame clock. */
function fakeMic(signal: (i: number) => number = () => 0) {
	let frequency = 0;
	let phase = 0;
	const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
	const stream = { getTracks: () => tracks };
	const analyser = {
		fftSize: 0,
		getFloatTimeDomainData: vi.fn((array: Float32Array) => {
			for (let i = 0; i < array.length; i++) {
				array[i] = frequency > 0 ? 0.5 * Math.sin(2 * Math.PI * frequency * ((phase + i) / SAMPLE_RATE)) : signal(i);
			}
			phase += array.length;
		}),
		disconnect: vi.fn()
	};
	const source = { connect: vi.fn(), disconnect: vi.fn() };
	const context = {
		sampleRate: SAMPLE_RATE,
		createMediaStreamSource: vi.fn(() => source),
		createAnalyser: vi.fn(() => analyser),
		close: vi.fn(() => Promise.resolve())
	};
	let pending: ((t: number) => void) | null = null;
	let nextId = 1;
	let now = 0;
	const deps: MicTrackerDeps = {
		getUserMedia: vi.fn(() => Promise.resolve(stream)),
		createAudioContext: vi.fn(() => context),
		requestFrame: vi.fn((callback) => {
			pending = callback;
			return nextId++;
		}),
		cancelFrame: vi.fn(() => {
			pending = null;
		})
	};
	return {
		deps,
		tracks,
		analyser,
		source,
		context,
		setFrequency(hz: number) {
			frequency = hz;
		},
		/** Runs the pending frame, if any. */
		frame() {
			const callback = pending;
			pending = null;
			now += 16;
			callback?.(now);
		},
		get hasPendingFrame() {
			return pending !== null;
		}
	};
}

function track(mic: ReturnType<typeof fakeMic>) {
	const readings: MicReading[] = [];
	const tracker = new MicTracker((r) => readings.push(r), mic.deps);
	return { tracker, readings };
}

describe('midiNoteName', () => {
	it('names notes with octave', () => {
		expect(midiNoteName(69)).toBe('A4');
		expect(midiNoteName(60)).toBe('C4');
		expect(midiNoteName(61)).toBe('C#4');
		expect(midiNoteName(40)).toBe('E2');
	});
});

describe('MicTracker', () => {
	it('does not open the mic until start()', () => {
		const mic = fakeMic();
		track(mic);
		expect(mic.deps.getUserMedia).not.toHaveBeenCalled();
		expect(mic.deps.createAudioContext).not.toHaveBeenCalled();
		expect(mic.deps.requestFrame).not.toHaveBeenCalled();
	});

	it('asks for the raw mic by default: no echo cancellation, noise suppression or auto gain', async () => {
		const mic = fakeMic();
		const { tracker } = track(mic);
		await tracker.start();
		expect(mic.deps.getUserMedia).toHaveBeenCalledWith({
			audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
		});
		tracker.stop();
	});

	it('turns on echo cancellation only when asked, keeping the rest off', async () => {
		const mic = fakeMic();
		const tracker = new MicTracker(() => {}, mic.deps, { echoCancellation: true });
		await tracker.start();
		expect(mic.deps.getUserMedia).toHaveBeenCalledWith({
			audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false }
		});
		tracker.stop();
	});

	it('reports its input latency: the track latency plus half a frame', async () => {
		const mic = fakeMic();
		const { tracker } = track(mic);
		expect(tracker.inputLatencyMs).toBeNull();
		await tracker.start();
		// 2048 samples at 48 kHz, halved.
		expect(tracker.inputLatencyMs).toBeCloseTo((1024 / SAMPLE_RATE) * 1000, 6);
		(mic.tracks[0] as { getSettings?: () => { latency?: number } }).getSettings = () => ({ latency: 0.01 });
		expect(tracker.inputLatencyMs).toBeCloseTo(10 + (1024 / SAMPLE_RATE) * 1000, 6);
		tracker.stop();
		expect(tracker.inputLatencyMs).toBeNull();
	});

	it('reports A4 at about 0 cents for a 440 Hz sine', async () => {
		const mic = fakeMic();
		mic.setFrequency(440);
		const { tracker, readings } = track(mic);
		await tracker.start();
		expect(mic.source.connect).toHaveBeenCalledWith(mic.analyser);
		mic.frame();
		expect(readings).toHaveLength(1);
		expect(readings[0]).toMatchObject({ midi: 69, noteName: 'A4' });
		expect(Math.abs(readings[0].cents!)).toBeLessThan(2);
		expect(readings[0].confidence).toBeGreaterThan(0.9);
		expect(readings[0].timeMs).toBe(16);
	});

	it('reports negative cents for a flat tone', async () => {
		const mic = fakeMic();
		mic.setFrequency(440 * Math.pow(2, -20 / 1200));
		const { tracker, readings } = track(mic);
		await tracker.start();
		mic.frame();
		expect(readings[0]).toMatchObject({ midi: 69, noteName: 'A4' });
		expect(readings[0].cents!).toBeCloseTo(-20, 0);
	});

	it('reports no note for silence', async () => {
		const mic = fakeMic(() => 0);
		const { tracker, readings } = track(mic);
		await tracker.start();
		mic.frame();
		mic.frame();
		expect(readings).toHaveLength(2);
		expect(readings[0]).toEqual({ timeMs: 16, frequency: null, confidence: 0, midi: null, noteName: null, cents: null, level: 0 });
	});

	it('keeps reading frame after frame', async () => {
		const mic = fakeMic();
		mic.setFrequency(261.63);
		const { tracker, readings } = track(mic);
		await tracker.start();
		for (let i = 0; i < 5; i++) mic.frame();
		expect(readings.map((r) => r.noteName)).toEqual(['C4', 'C4', 'C4', 'C4', 'C4']);
	});

	it('stop() stops tracks, disconnects nodes, cancels the frame and closes its context', async () => {
		const mic = fakeMic();
		const { tracker, readings } = track(mic);
		await tracker.start();
		expect(tracker.running).toBe(true);
		tracker.stop();
		expect(tracker.running).toBe(false);
		for (const t of mic.tracks) expect(t.stop).toHaveBeenCalled();
		expect(mic.source.disconnect).toHaveBeenCalled();
		expect(mic.analyser.disconnect).toHaveBeenCalled();
		expect(mic.deps.cancelFrame).toHaveBeenCalled();
		expect(mic.context.close).toHaveBeenCalled();
		expect(mic.hasPendingFrame).toBe(false);
		mic.frame();
		expect(readings).toHaveLength(0);
		tracker.stop(); // idempotent
	});

	it('leaves a shared AudioContext open on stop', async () => {
		const mic = fakeMic();
		const tracker = new MicTracker(() => {}, { ...mic.deps, audioContext: mic.context });
		await tracker.start();
		tracker.stop();
		expect(mic.deps.createAudioContext).not.toHaveBeenCalled();
		expect(mic.context.close).not.toHaveBeenCalled();
		expect(mic.source.disconnect).toHaveBeenCalled();
	});

	it('releases a stream that arrives after stop()', async () => {
		const mic = fakeMic();
		const { tracker } = track(mic);
		const starting = tracker.start();
		tracker.stop();
		await starting;
		for (const t of mic.tracks) expect(t.stop).toHaveBeenCalled();
		expect(mic.deps.createAudioContext).not.toHaveBeenCalled();
		expect(tracker.running).toBe(false);
	});

	it('propagates a permission error from start()', async () => {
		const mic = fakeMic();
		mic.deps.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
		const { tracker } = track(mic);
		await expect(tracker.start()).rejects.toThrow('denied');
		expect(tracker.running).toBe(false);
	});

	it('hears soft singing, and measures how loud it is', async () => {
		// About -47 dBFS: a phone at arm's length with automatic gain off.
		const mic = fakeMic((i) => 0.006 * Math.sin((2 * Math.PI * 330 * i) / SAMPLE_RATE));
		const { tracker, readings } = track(mic);
		await tracker.start();
		mic.frame();
		expect(readings[0].noteName).toBe('E4');
		expect(readings[0].level).toBeCloseTo(0.006 / Math.SQRT2, 3);
	});

	it('cuts rumble before the analyser where the browser can', async () => {
		const mic = fakeMic();
		const filter = { type: '', frequency: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() };
		Object.assign(mic.context, { createBiquadFilter: () => filter });
		const { tracker } = track(mic);
		await tracker.start();
		expect(filter).toMatchObject({ type: 'highpass', frequency: { value: RUMBLE_CUTOFF_HZ } });
		expect(mic.source.connect).toHaveBeenCalledWith(filter);
		expect(filter.connect).toHaveBeenCalledWith(mic.analyser);
		tracker.stop();
		expect(filter.disconnect).toHaveBeenCalled();
	});

	it('wakes a suspended context, without asking on every frame', async () => {
		const mic = fakeMic();
		const context = Object.assign(mic.context, { state: 'suspended', resume: vi.fn(() => Promise.resolve()) });
		const { tracker } = track(mic);
		await tracker.start();
		for (let i = 0; i < 10; i++) mic.frame();
		expect(context.resume).toHaveBeenCalledTimes(1);
		for (let i = 0; i < 30; i++) mic.frame();
		expect(context.resume).toHaveBeenCalledTimes(2);
		context.state = 'running';
		for (let i = 0; i < 60; i++) mic.frame();
		expect(context.resume).toHaveBeenCalledTimes(2);
	});

	it('knows when the mic was taken away', async () => {
		const mic = fakeMic();
		const context = Object.assign(mic.context, { state: 'running', resume: vi.fn(() => Promise.resolve()) });
		const track0 = mic.tracks[0] as { readyState?: string; muted?: boolean };
		const { tracker } = track(mic);
		await tracker.start();
		expect(tracker.health).toBe('ok');
		track0.muted = true;
		for (let i = 0; i < 30; i++) mic.frame();
		expect(tracker.health).toBe('ok');
		for (let i = 0; i < 60; i++) mic.frame();
		expect(tracker.health).toBe('stalled');
		track0.muted = false;
		mic.frame();
		expect(tracker.health).toBe('ok');
		context.state = 'interrupted';
		for (let i = 0; i < 60; i++) mic.frame();
		expect(tracker.health).toBe('ok');
		for (let i = 0; i < 80; i++) mic.frame();
		expect(tracker.health).toBe('stalled');
		context.state = 'running';
		mic.frame();
		expect(tracker.health).toBe('ok');
		track0.readyState = 'ended';
		expect(tracker.health).toBe('ended');
	});

	it('expects no sound from a page out of sight', async () => {
		const mic = fakeMic();
		let hidden = true;
		(mic.tracks[0] as { muted?: boolean }).muted = true;
		mic.deps.hidden = () => hidden;
		const { tracker } = track(mic);
		await tracker.start();
		for (let i = 0; i < 200; i++) mic.frame();
		expect(tracker.health).toBe('ok');
		hidden = false;
		for (let i = 0; i < 70; i++) mic.frame();
		expect(tracker.health).toBe('stalled');
	});
});
