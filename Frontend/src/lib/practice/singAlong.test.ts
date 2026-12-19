import { describe, expect, it } from 'vitest';
import { midiToFrequency } from '$lib/audio/pitch/notes';
import { MicError, type PitchTracker } from './pitchMode';
import type { PitchFrame } from './pitchSession';
import {
	DEFAULT_INPUT_LATENCY_MS,
	DEFAULT_OUTPUT_LATENCY_MS,
	estimateLatencyMs,
	SingAlongController,
	type SingAlongPlayer,
	type SingAlongState,
	type SingAlongStep
} from './singAlong';

// 120 BPM in 4/4 at the piece's own tempo: a quarter note is 500 ms.
const MS_PER_WHOLE = 2000;
const FRAME_MS = 16;

/** A player on a fake clock: `advance` moves the position by the real time
 * passed, scaled by the tempo, while playing. */
class FakePlayer implements SingAlongPlayer {
	positionMs = 0;
	isPlaying = false;
	tempoBPM = 120;
	baseBPM = 120;
	duration = 60_000;
	outputLatencyMs: number | null = null;
	unlocks = 0;
	pauses = 0;
	async play() {
		this.isPlaying = true;
	}
	pause() {
		this.pauses++;
		this.isPlaying = false;
	}
	unlock() {
		this.unlocks++;
	}
	advance(realMs: number) {
		if (!this.isPlaying) return;
		this.positionMs = Math.min(this.duration, this.positionMs + (realMs * this.tempoBPM) / this.baseBPM);
	}
}

function fakeTracker(fail?: unknown) {
	let onFrame: ((frame: PitchFrame) => void) | null = null;
	let stops = 0;
	const tracker: PitchTracker = {
		async start(cb) {
			if (fail) throw fail;
			onFrame = cb;
		},
		stop() {
			stops++;
			onFrame = null;
		}
	};
	return {
		tracker,
		emit: (frame: PitchFrame) => onFrame?.(frame),
		get listening() {
			return onFrame !== null;
		},
		get stops() {
			return stops;
		}
	};
}

/** Quarter notes from bar 1, one per pitch. */
function quarters(pitches: number[], ids = pitches.map((_, i) => `n${i}`)): SingAlongStep<string>[] {
	return pitches.map((midi, i) => ({ wholes: i * 0.25, durationWholes: 0.25, noteIds: [ids[i]], midiPitches: [midi] }));
}

const PITCHES = [60, 64, 67, 72, 67, 64, 60, 64];

function setup(
	options: { steps?: SingAlongStep<string>[]; latency?: number; fail?: unknown } = {}
) {
	const player = new FakePlayer();
	const mic = fakeTracker(options.fail);
	const seen: SingAlongState<string>[] = [];
	let mutes = 0;
	let unmutes = 0;
	const controller = new SingAlongController<string>({
		player,
		createTracker: () => mic.tracker,
		onChange: (state) => seen.push(state),
		muteOwnPart: () => {
			mutes++;
			return () => unmutes++;
		},
		estimateLatency: () => options.latency ?? 0
	});
	const steps = options.steps ?? quarters(PITCHES);
	controller.setSteps(steps, MS_PER_WHOLE);
	let now = 1000;

	/** Runs `ms` of real time in frames. `sing` picks the frame's pitch from
	 * the piece position the singer is responding to (null = silence). */
	function run(ms: number, sing: (pieceMs: number) => number | null = () => null) {
		for (let t = 0; t < ms; t += FRAME_MS) {
			now += FRAME_MS;
			player.advance(FRAME_MS);
			const midi = sing(player.positionMs);
			mic.emit({ timeMs: now, frequency: midi === null ? null : midiToFrequency(midi), confidence: midi === null ? 0 : 0.95 });
		}
	}

	/** `ms` of real time with no frames at all (a backgrounded tab). */
	function gap(ms: number) {
		now += ms;
		player.advance(ms);
	}

	return {
		player,
		mic,
		seen,
		controller,
		run,
		gap,
		get mutes() {
			return mutes;
		},
		get unmutes() {
			return unmutes;
		}
	};
}

/** Sings the written pitch at each piece position, `lagMs` late. */
function singing(steps: SingAlongStep<string>[], lagMs = 0, pitchOffset = 0) {
	return (pieceMs: number): number | null => {
		const at = pieceMs - lagMs;
		const step = steps.find((s) => at >= s.wholes * MS_PER_WHOLE && at < (s.wholes + s.durationWholes) * MS_PER_WHOLE);
		return step ? step.midiPitches[0] + pitchOffset : null;
	};
}

describe('estimateLatencyMs', () => {
	it('adds the reported output and input latency', () => {
		expect(estimateLatencyMs({ outputMs: 30, inputMs: 25 })).toBe(55);
	});
	it('falls back to constants for what is not reported', () => {
		expect(estimateLatencyMs({ outputMs: null, inputMs: null })).toBe(DEFAULT_OUTPUT_LATENCY_MS + DEFAULT_INPUT_LATENCY_MS);
		expect(estimateLatencyMs({ outputMs: 10, inputMs: null })).toBe(10 + DEFAULT_INPUT_LATENCY_MS);
		expect(estimateLatencyMs({ outputMs: Number.NaN, inputMs: 5 })).toBe(DEFAULT_OUTPUT_LATENCY_MS + 5);
	});
});

describe('SingAlongController', () => {
	it('starts mic and playback together with the part muted', async () => {
		const t = setup();
		expect(t.controller.state.status).toBe('idle');
		await t.controller.start();
		expect(t.controller.state.status).toBe('running');
		expect(t.controller.state.mic).toBe('listening');
		expect(t.controller.state.total).toBe(PITCHES.length);
		expect(t.player.isPlaying).toBe(true);
		expect(t.player.unlocks).toBe(1);
		expect(t.mutes).toBe(1);
		expect(t.unmutes).toBe(0);
	});

	it('reports verdicts as notes pass', async () => {
		const t = setup();
		const steps = quarters(PITCHES);
		await t.controller.start();
		t.run(400, singing(steps));
		expect(t.controller.state.verdicts.size).toBe(0);
		// The first note's judge window closes 50 ms before its end (500 ms).
		t.run(150, singing(steps));
		expect(t.controller.state.verdicts.get('n0')).toBe('green');
		expect(t.controller.state.verdicts.has('n1')).toBe(false);
		t.run(1000, singing(steps));
		expect([...t.controller.state.verdicts.keys()]).toEqual(['n0', 'n1', 'n2']);
		expect(t.controller.state.tally.green).toBe(3);
		expect(t.controller.state.status).toBe('running');
	});

	it('scores silence red, not unscored', async () => {
		const t = setup();
		await t.controller.start();
		t.run(1600);
		expect([...t.controller.state.verdicts.values()]).toEqual(['red', 'red', 'red']);
		expect(t.controller.state.tally).toEqual({ green: 0, amber: 0, red: 3, unscored: 0 });
	});

	it('shows the needle against the note being sung', async () => {
		const t = setup();
		await t.controller.start();
		t.run(200, () => 60.2);
		expect(t.controller.state.centsOff).toBeCloseTo(20, 5);
		t.run(32);
		expect(t.controller.state.centsOff).toBeNull();
	});

	it('finishes once every note has a verdict, and keeps them', async () => {
		const t = setup();
		const steps = quarters(PITCHES);
		await t.controller.start();
		t.run(PITCHES.length * 500 + 100, singing(steps));
		expect(t.controller.state.status).toBe('ended');
		expect(t.controller.state.endReason).toBe('finished');
		expect(t.controller.state.tally.green).toBe(PITCHES.length);
		expect(t.controller.state.verdicts.size).toBe(PITCHES.length);
		expect(t.mic.stops).toBe(1);
		expect(t.controller.state.mic).toBe('prompt');
		expect(t.unmutes).toBe(1);
		// Playback carries on: the other parts may still be singing.
		expect(t.player.isPlaying).toBe(true);
	});

	it('finishes when playback reaches the end, judging what is left', async () => {
		const steps = quarters(PITCHES);
		const t = setup({ steps, latency: 100 });
		t.player.duration = PITCHES.length * 500;
		await t.controller.start();
		t.run(PITCHES.length * 500 + 200, singing(steps));
		expect(t.controller.state.endReason).toBe('finished');
		expect(t.controller.state.verdicts.size).toBe(PITCHES.length);
	});

	it('ends on pause, keeping verdicts and finalizing only passed notes', async () => {
		const t = setup();
		const steps = quarters(PITCHES);
		await t.controller.start();
		t.run(700, singing(steps));
		t.player.pause();
		t.run(32, singing(steps));
		const state = t.controller.state;
		expect(state.status).toBe('ended');
		expect(state.endReason).toBe('paused');
		expect([...state.verdicts.entries()]).toEqual([['n0', 'green']]);
		expect(t.mic.listening).toBe(false);
		expect(t.unmutes).toBe(1);
	});

	it('ends on a seek either way', async () => {
		for (const jump of [3000, -400]) {
			const t = setup();
			await t.controller.start();
			t.run(800, () => 60);
			t.player.positionMs += jump;
			t.run(32, () => 60);
			expect(t.controller.state.endReason).toBe('seeked');
			expect(t.controller.state.verdicts.has('n0')).toBe(true);
		}
	});

	it('does not mistake a long frame gap for a seek', async () => {
		const t = setup();
		await t.controller.start();
		t.run(200);
		// A backgrounded tab: no frames for a while, playback carries on.
		t.gap(3000);
		t.run(32);
		expect(t.controller.state.status).toBe('running');
	});

	it('ends on a tempo change', async () => {
		const t = setup();
		await t.controller.start();
		t.run(600);
		t.player.tempoBPM = 90;
		t.run(32);
		expect(t.controller.state.endReason).toBe('tempo');
		expect(t.controller.state.verdicts.get('n0')).toBe('red');
	});

	it('stop() pauses playback and keeps verdicts', async () => {
		const t = setup();
		await t.controller.start();
		t.run(600);
		t.controller.stop();
		expect(t.player.isPlaying).toBe(false);
		expect(t.controller.state.endReason).toBe('stopped');
		expect(t.controller.state.verdicts.get('n0')).toBe('red');
		expect(t.mic.stops).toBe(1);
		// Later frames from a stale tracker change nothing.
		t.run(600);
		expect(t.controller.state.verdicts.size).toBe(1);
	});

	it('end() leaves playback alone', async () => {
		const t = setup();
		await t.controller.start();
		t.run(100);
		t.controller.end();
		expect(t.controller.state.endReason).toBe('interrupted');
		expect(t.player.isPlaying).toBe(true);
	});

	it('a new part ends the run', async () => {
		const t = setup();
		await t.controller.start();
		t.run(100);
		t.controller.setSteps(quarters([50, 52]), MS_PER_WHOLE);
		expect(t.controller.state.endReason).toBe('interrupted');
	});

	it('a new start clears the last run', async () => {
		const t = setup();
		await t.controller.start();
		t.run(600);
		t.controller.stop();
		expect(t.controller.state.verdicts.size).toBe(1);
		await t.controller.start();
		expect(t.controller.state.status).toBe('running');
		expect(t.controller.state.verdicts.size).toBe(0);
		expect(t.controller.state.tally.red).toBe(0);
		expect(t.controller.state.endReason).toBeNull();
		expect(t.mutes).toBe(2);
	});

	it('clearVerdicts forgets the last run', async () => {
		const t = setup();
		await t.controller.start();
		t.run(600);
		t.controller.stop();
		t.controller.clearVerdicts();
		expect(t.controller.state.status).toBe('idle');
		expect(t.controller.state.verdicts.size).toBe(0);
		expect(t.controller.state.endReason).toBeNull();
	});

	it('scores only the notes from where playback starts', async () => {
		const t = setup();
		const steps = quarters(PITCHES);
		// Halfway through the second note: it is skipped, the third is first.
		t.player.positionMs = 750;
		await t.controller.start();
		expect(t.controller.state.total).toBe(PITCHES.length - 2);
		t.run(250 + 500, singing(steps));
		expect([...t.controller.state.verdicts.entries()]).toEqual([['n2', 'green']]);
	});

	it('follows the playback tempo', async () => {
		const t = setup();
		const steps = quarters(PITCHES);
		// Half speed: every note lasts 1000 ms of real time.
		t.player.tempoBPM = 60;
		await t.controller.start();
		t.run(900, singing(steps));
		expect(t.controller.state.verdicts.size).toBe(0);
		t.run(1200, singing(steps));
		expect([...t.controller.state.verdicts.values()]).toEqual(['green', 'green']);
	});

	it('applies the latency once, inside the scorer', async () => {
		// The singer is heard 300 ms late (every note a new pitch, so a frame
		// shifted twice, or not at all, mostly lands on the wrong note).
		const steps = quarters(PITCHES);
		const t = setup({ steps, latency: 300 });
		await t.controller.start();
		expect(t.controller.state.latencyMs).toBe(300);
		// The first note's window ends at 450 ms note time, so its verdict
		// arrives once frames reach 750 ms, not 1050.
		t.run(736, singing(steps, 300));
		expect(t.controller.state.verdicts.size).toBe(0);
		t.run(32, singing(steps, 300));
		expect(t.controller.state.verdicts.get('n0')).toBe('green');
		t.run(PITCHES.length * 500, singing(steps, 300));
		expect(t.controller.state.tally.green).toBe(PITCHES.length);

		// Same singing with no latency allowed: entries land late, so the
		// notes are no longer green.
		const u = setup({ steps, latency: 0 });
		await u.controller.start();
		u.run(PITCHES.length * 500 + 400, singing(steps, 300));
		expect(u.controller.state.tally.green).toBeLessThan(PITCHES.length);
	});

	it('takes the latency from the player and tracker by default', async () => {
		const player = new FakePlayer();
		player.outputLatencyMs = 30;
		const tracker: PitchTracker = { async start() {}, stop() {}, inputLatencyMs: () => 20 };
		const controller = new SingAlongController<string>({ player, createTracker: () => tracker });
		controller.setSteps(quarters([60]), MS_PER_WHOLE);
		await controller.start();
		expect(controller.state.latencyMs).toBe(50);
	});

	it('a refused mic never starts playback', async () => {
		const t = setup({ fail: new MicError('denied') });
		await t.controller.start();
		expect(t.controller.state.status).toBe('idle');
		expect(t.controller.state.mic).toBe('denied');
		expect(t.player.isPlaying).toBe(false);
		expect(t.unmutes).toBe(1);
	});

	it('stop while asking for the mic cancels the start', async () => {
		const t = setup();
		const starting = t.controller.start();
		expect(t.controller.state.status).toBe('starting');
		t.controller.stop();
		await starting;
		expect(t.controller.state.status).toBe('ended');
		expect(t.player.isPlaying).toBe(false);
		expect(t.unmutes).toBe(1);
	});
});
