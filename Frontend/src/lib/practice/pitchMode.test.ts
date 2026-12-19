import { describe, expect, it } from 'vitest';
import { midiToFrequency } from '$lib/audio/pitch/notes';
import { PitchSession, type PitchFrame } from './pitchSession';
import {
	MicError,
	PitchModeController,
	REFERENCE_TAIL_MS,
	matchedStepIndex,
	micErrorKind,
	needlePosition,
	type PitchModeState,
	type PitchTracker
} from './pitchMode';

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

function setup(fail?: unknown, steps = [{ midiPitches: [60] }, { midiPitches: [62] }]) {
	const fake = fakeTracker(fail);
	const seen: PitchModeState[] = [];
	const controller = new PitchModeController(new PitchSession(steps), () => fake.tracker, (s) => seen.push(s));
	return { fake, seen, controller };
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

describe('PitchModeController permission flow', () => {
	it('starts in prompt, then requesting, then listening', async () => {
		const { controller, seen } = setup();
		expect(controller.state.mic).toBe('prompt');
		const started = controller.start();
		expect(controller.state.mic).toBe('requesting');
		await started;
		expect(controller.state.mic).toBe('listening');
		expect(seen.map((s) => s.mic)).toEqual(['requesting', 'listening']);
	});

	it('reports a refused mic as denied', async () => {
		const { controller } = setup({ name: 'NotAllowedError' });
		await controller.start();
		expect(controller.state.mic).toBe('denied');
	});

	it('reports a missing mic as unavailable', async () => {
		const { controller } = setup(new MicError('unavailable'));
		await controller.start();
		expect(controller.state.mic).toBe('unavailable');
	});

	it('stop releases the tracker and goes back to prompt', async () => {
		const { controller, fake } = setup();
		await controller.start();
		controller.stop();
		expect(fake.stopped).toBe(1);
		expect(controller.state.mic).toBe('prompt');
	});

	it('a start abandoned by stop does not come back to life', async () => {
		const { controller, fake } = setup();
		const started = controller.start();
		controller.stop();
		await started;
		expect(controller.state.mic).toBe('prompt');
		expect(fake.stopped).toBe(2);
	});
});

describe('PitchModeController frames', () => {
	it('feeds frames to the session: needle, match, then finished', async () => {
		const { controller, fake } = setup();
		await controller.start();
		fake.emit(sung(0, 60.2));
		expect(controller.state.session.status).toBe('holding');
		expect(controller.state.session.centsOff).toBeCloseTo(20);
		for (let t = 50; t <= 400; t += 50) fake.emit(sung(t, 60));
		expect(controller.state.session.status).toBe('matched');
		expect(matchedStepIndex(controller.state.session)).toBe(0);
		fake.emit(sung(420, 62));
		expect(controller.state.session.stepIndex).toBe(1);
		expect(matchedStepIndex(controller.state.session)).toBeNull();
		for (let t = 470; t <= 820; t += 50) fake.emit(sung(t, 62));
		expect(controller.state.session.status).toBe('finished');
		// The last step skips 'matched' but still counts as matched.
		expect(matchedStepIndex(controller.state.session)).toBe(1);
	});

	it('ignores frames after stop', async () => {
		const { controller, fake } = setup();
		let late: ((f: PitchFrame) => void) | null = null;
		fake.tracker.start = async (cb) => {
			late = cb;
		};
		await controller.start();
		controller.stop();
		late!(sung(0, 60));
		expect(controller.state.session.status).toBe('listening');
	});

	it('jumping past the end finishes without a match', () => {
		const { controller } = setup();
		controller.goTo(5);
		expect(controller.state.session.status).toBe('finished');
		expect(matchedStepIndex(controller.state.session)).toBeNull();
	});
});

describe('PitchModeController reference suppression', () => {
	/** A controller on a hand-driven clock; `at` moves the clock and sends a
	 * frame stamped with the same time. */
	async function setupClock() {
		const fake = fakeTracker();
		let clock = 0;
		const controller = new PitchModeController(
			new PitchSession([{ midiPitches: [60] }, { midiPitches: [62] }]),
			() => fake.tracker,
			() => {},
			() => clock
		);
		await controller.start();
		const at = (t: number, midi: number) => {
			clock = t;
			fake.emit(sung(t, midi));
		};
		return { controller, at };
	}

	it('ignores frames during the window, so a matching tone does not advance', async () => {
		const { controller, at } = await setupClock();
		controller.suppressFor(1000);
		expect(controller.suppressed).toBe(true);
		for (let t = 0; t < 1000; t += 50) at(t, 60);
		expect(controller.state.session).toMatchObject({
			stepIndex: 0,
			status: 'listening',
			holdProgress: 0,
			centsOff: null
		});
	});

	it('drops the hold in progress, which restarts from scratch after the window', async () => {
		const { controller, at } = await setupClock();
		for (let t = 0; t <= 300; t += 50) at(t, 60);
		expect(controller.state.session.status).toBe('holding');
		controller.suppressFor(200);
		// The needle rests idle with no reading.
		expect(controller.state.session).toMatchObject({ status: 'listening', holdProgress: 0, centsOff: null });
		at(350, 60);
		at(450, 60);
		expect(controller.state.session.status).toBe('listening');
		expect(controller.suppressed).toBe(true);
		// The window ran from 300 to 500. The full 400 ms hold again, from the first frame after the window.
		for (let t = 550; t < 950; t += 50) at(t, 60);
		expect(controller.state.session.status).toBe('holding');
		at(950, 60);
		expect(controller.state.session).toMatchObject({ stepIndex: 0, status: 'matched' });
		at(1000, 62);
		expect(controller.state.session.stepIndex).toBe(1);
	});

	it('keeps the longer of two overlapping windows', async () => {
		const { controller } = await setupClock();
		controller.suppressFor(1000);
		controller.suppressFor(100);
		expect(controller.suppressed).toBe(true);
	});

	it('works before the mic is started', () => {
		let clock = 0;
		const controller = new PitchModeController(
			new PitchSession([{ midiPitches: [60] }]),
			() => fakeTracker().tracker,
			() => {},
			() => clock
		);
		controller.suppressFor(REFERENCE_TAIL_MS);
		expect(controller.state.mic).toBe('prompt');
		expect(controller.suppressed).toBe(true);
		clock = REFERENCE_TAIL_MS;
		expect(controller.suppressed).toBe(false);
	});
});

describe('needlePosition', () => {
	it('maps cents onto -1..1, clamped, and null to null', () => {
		expect(needlePosition(0)).toBe(0);
		expect(needlePosition(25)).toBe(0.5);
		expect(needlePosition(-50)).toBe(-1);
		expect(needlePosition(300)).toBe(1);
		expect(needlePosition(null)).toBeNull();
	});
});
