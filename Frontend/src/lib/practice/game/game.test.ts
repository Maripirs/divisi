// @vitest-environment jsdom
// jsdom for `DOMParser`, which `parseMusicXmlFile` needs.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from 'notation-engine';
import { parseMusicXmlFile } from '$lib/musicxml/parser';
import type { SingAlongPlayer } from '../singAlong';
import { CountInPlayer, countInBeats } from './countIn';
import { buildGamePart, partChoices } from './gamePart';
import { judge, multiplierFor, totalsOf, type Grade, type JudgedNote } from './gameScore';
import { HeldMic, MIC_IDLE_MS, REOPEN_EVERY_MS } from './heldMic';
import { MicListener } from '../pitchMode';
import type { PitchFrame } from '../pitchSession';
import { placePitch, positionInKey, staffPosition } from './pitchTrail';
import { buildTimeLane } from './timeLane';

const parsed = parseMusicXmlFile(
	readFileSync('static/fixtures/demo/Mozart_Lacrymosa_from_Requiem_SATB_with_piano.musicxml', 'utf8')
);

describe('buildTimeLane on Lacrymosa', () => {
	const choices = partChoices(parsed);
	it('offers the four voices and not the piano', () => {
		expect(choices.map((c) => c.label)).toHaveLength(4);
	});

	for (const choice of partChoices(parsed)) {
		describe(choice.label, () => {
			const part = buildGamePart(engine, parsed, choice);
			const engraved = engine.layoutScore(part.score, { staffSpacePx: 10, header: false });
			const lane = buildTimeLane(engraved, part.score, part.onsets);
			const heads = new Map(lane.layout.measures.flatMap((m) => m.notes.map((n) => [n.id, n.bounds] as const)));

			it('is one line, in order, that only ever moves forward', () => {
				expect(engraved.systems).toHaveLength(1);
				let last = -Infinity;
				for (let w = -1; w < lane.endWholes + 1; w += 1 / 64) {
					const x = lane.xAt(w);
					expect(x).toBeGreaterThan(last);
					expect(lane.wholesAt(x)).toBeCloseTo(w, 4);
					last = x;
				}
			});

			it('puts every note under the playhead at its own onset', () => {
				part.steps.forEach((step, i) => {
					const lefts = part.heads[i].map((h) => heads.get(h.id)!).map((b) => b.x + b.width / 2);
					expect(Math.min(...lefts)).toBeCloseTo(lane.xAt(step.wholes), 1);
				});
			});

			it('slides at one speed through at least most of the piece', () => {
				const speeds: number[] = [];
				for (let w = 0; w < lane.endWholes; w += 1 / 16) speeds.push(lane.xAt(w + 1 / 16) - lane.xAt(w));
				speeds.sort((a, b) => a - b);
				const middle = speeds[speeds.length >> 1];
				expect(speeds.filter((s) => Math.abs(s - middle) < middle * 0.05).length / speeds.length).toBeGreaterThan(0.7);
			});

			it('keeps noteheads their size and never closes a gap', () => {
				const before = new Map(engraved.measures.flatMap((m) => m.notes.map((n) => [n.id, n.bounds] as const)));
				for (const [id, bounds] of heads) expect(bounds.width).toBeCloseTo(before.get(id)!.width, 6);
				expect(lane.layout.width).toBeGreaterThanOrEqual(engraved.width);
			});
		});
	}

	it('joins ties into one long note with every head in it', () => {
		const joined = choices.flatMap((choice) => {
			const part = buildGamePart(engine, parsed, choice);
			return part.steps.filter((step, i) => step.noteIds.length > part.heads[i].length);
		});
		expect(joined.length).toBeGreaterThan(0);
	});
});

describe('pitch placement', () => {
	const pos = (step: 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B', octave: number) => staffPosition({ step, octave });

	it('puts each key note exactly on its line or space', () => {
		expect(positionInKey(60, 0)).toBeCloseTo(pos('C', 4));
		expect(positionInKey(66, 1)).toBeCloseTo(pos('F', 4)); // F sharp in G major
		expect(positionInKey(70, -1)).toBeCloseTo(pos('B', 4)); // B flat in F major
		expect(positionInKey(61, 0)).toBeCloseTo(pos('C', 4) + 0.5);
	});

	it('rises with pitch in every key, also while pulled to an accidental', () => {
		for (let fifths = -7; fifths <= 7; fifths++) {
			let last = -Infinity;
			for (let midi = 40; midi < 80; midi += 0.1) {
				const place = placePitch(midi, [{ midi: 61, position: pos('C', 4) }], fifths, false)!;
				expect(place.position).toBeGreaterThan(last);
				last = place.position;
			}
		}
	});

	it('runs through an accidental sung in tune, and lands on a wrong note sung instead', () => {
		const cSharp = { midi: 61, position: pos('C', 4) };
		expect(placePitch(61, [cSharp], 0, false)!.position).toBeCloseTo(pos('C', 4));
		expect(placePitch(64, [cSharp], 0, false)!.position).toBeCloseTo(pos('E', 4));
	});

	it('folds octaves only when asked and picks the nearest chord head', () => {
		const a4 = { midi: 69, position: pos('A', 4) };
		expect(placePitch(57, [a4], 0, true)!.cents).toBeCloseTo(0);
		expect(placePitch(57, [a4], 0, false)!.cents).toBeCloseTo(-1200);
		expect(placePitch(63.8, [{ midi: 60, position: 28 }, { midi: 64, position: 30 }], 0, false)!.target).toBe(1);
	});
});

describe('game score', () => {
	const run = (...grades: Grade[]) => totalsOf(new Map<number, JudgedNote>(grades.map((grade, i) => [i, { grade, hint: null }])));

	it('grades verdicts and says which way a note was off', () => {
		expect(judge({ verdict: 'green', medianCents: 5, coverage: 0.95 }).grade).toBe('perfect');
		expect(judge({ verdict: 'green', medianCents: 20, coverage: 0.95 }).grade).toBe('good');
		expect(judge({ verdict: 'amber', medianCents: -40, coverage: 0.2 })).toEqual({ grade: 'close', hint: 'low' });
		expect(judge({ verdict: 'red', medianCents: null, coverage: 0 })).toEqual({ grade: 'miss', hint: 'silent' });
	});

	it('multiplies points in a streak, which a miss ends and a skip does not', () => {
		expect([1, 5, 10, 20].map(multiplierFor)).toEqual([1, 2, 3, 4]);
		expect(run('good', 'good', 'skip', 'good').streak).toBe(3);
		expect(run('good', 'good', 'miss', 'good')).toMatchObject({ streak: 1, bestStreak: 2, judged: 4, accuracy: 0.75, stars: 2 });
		expect(run('perfect', 'perfect', 'perfect', 'perfect', 'perfect').points).toBe(600);
	});

	it('is empty and starless with nothing judged', () => {
		expect(run()).toMatchObject({ points: 0, accuracy: 0, stars: 0 });
		expect(run('skip')).toMatchObject({ judged: 0, stars: 0 });
	});
});

describe('count-in', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	const fake = () => {
		const player = {
			positionMs: 0,
			isPlaying: false,
			tempoBPM: 60,
			baseBPM: 60,
			duration: 1000,
			play: vi.fn(async () => void (player.isPlaying = true)),
			pause: vi.fn(() => void (player.isPlaying = false))
		};
		return player satisfies SingAlongPlayer;
	};

	it('counts the beats a singer feels', () => {
		expect(countInBeats({ beats: 4, beatType: 4 })).toEqual({ beats: 4, beatWholes: 0.25 });
		expect(countInBeats({ beats: 12, beatType: 8 })).toEqual({ beats: 4, beatWholes: 0.375 });
		expect(countInBeats({ beats: 6, beatType: 8 })).toEqual({ beats: 4, beatWholes: 0.375 });
		expect(countInBeats({ beats: 3, beatType: 8 })).toEqual({ beats: 3, beatWholes: 0.125 });
	});

	it('clicks a bar, then plays', async () => {
		const player = fake();
		const beats: number[] = [];
		const counted = new CountInPlayer(player, () => ({ beats: 3, beatMs: 500 }), (beat) => beats.push(beat));
		const done = counted.play();
		await vi.advanceTimersByTimeAsync(1400);
		expect(beats).toEqual([0, 1, 2]);
		expect(player.play).not.toHaveBeenCalled();
		expect(counted.leadMs).toBeCloseTo(100, 0);
		await vi.advanceTimersByTimeAsync(200);
		await done;
		expect(player.isPlaying).toBe(true);
		expect(counted.leadMs).toBe(0);
	});

	it('starts at once with nothing to count', async () => {
		const player = fake();
		const beats: number[] = [];
		await new CountInPlayer(player, () => ({ beats: 0, beatMs: 500 }), (beat) => beats.push(beat)).play();
		expect(player.isPlaying).toBe(true);
		expect(beats).toEqual([]);
	});

	it('never starts the music when stopped while counting', async () => {
		const player = fake();
		const counted = new CountInPlayer(player, () => ({ beats: 4, beatMs: 500 }), () => {});
		const done = counted.play();
		await vi.advanceTimersByTimeAsync(700);
		counted.pause();
		await done;
		await vi.advanceTimersByTimeAsync(5000);
		expect(player.play).not.toHaveBeenCalled();
	});
});

describe('held mic', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it('asks once across runs and lets go when idle', async () => {
		const start = vi.fn(async () => {});
		const stop = vi.fn();
		const open: boolean[] = [];
		const mic = new HeldMic(() => ({ start, stop }), (value) => open.push(value));
		const first = mic.createTracker();
		await first.start(() => {});
		first.stop();
		const second = mic.createTracker();
		await second.start(() => {});
		await vi.advanceTimersByTimeAsync(MIC_IDLE_MS * 2);
		expect(start).toHaveBeenCalledTimes(1);
		expect(stop).not.toHaveBeenCalled();
		second.stop();
		await vi.advanceTimersByTimeAsync(MIC_IDLE_MS);
		expect(stop).toHaveBeenCalledTimes(1);
		expect(open).toEqual([true, false]);
	});

	it('can be asked again after a refusal', async () => {
		const start = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce(undefined);
		const mic = new HeldMic(() => ({ start, stop: () => {} }));
		await expect(mic.createTracker().start(() => {})).rejects.toThrow('no');
		await mic.createTracker().start(() => {});
		expect(start).toHaveBeenCalledTimes(2);
	});

	/** A mic that opens when told to, as a phone's takes a moment. */
	const slow = () => {
		const opened: (() => void)[] = [];
		const feeds: ((frame: PitchFrame) => void)[] = [];
		const stop = vi.fn();
		const lost = vi.fn();
		let health: 'ok' | 'stalled' | 'ended' = 'ok';
		const mic = new HeldMic(() => ({
			start: (onFrame) => {
				feeds.push(onFrame);
				return new Promise<void>((resolve) => opened.push(resolve));
			},
			stop,
			health: () => health
		}), undefined, undefined, lost);
		return { mic, opened, feeds, stop, lost, die: () => (health = 'ended'), stall: () => (health = 'stalled'), frame: { timeMs: 1, frequency: 440, confidence: 1 } };
	};

	it('keeps listening when paused and started again while the mic opens', async () => {
		const { mic, opened, feeds, stop, frame } = slow();
		const listener = new MicListener(mic.createTracker);
		const heard = vi.fn();
		const abandoned = listener.start(() => {});
		listener.stop();
		const run = listener.start(heard);
		opened[0]();
		expect(await abandoned).toBe(false);
		expect(await run).toBe(true);
		feeds[0](frame);
		expect(heard).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(MIC_IDLE_MS * 2);
		expect(stop).not.toHaveBeenCalled();
		listener.stop();
		await vi.advanceTimersByTimeAsync(MIC_IDLE_MS);
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it('opens a new mic when the phone has ended the held one', async () => {
		const { mic, opened, feeds, stop, die, frame } = slow();
		const first = mic.createTracker();
		const started = first.start(() => {});
		opened[0]();
		await started;
		first.stop();
		die();
		const heard = vi.fn();
		const again = mic.createTracker().start(heard);
		expect(feeds).toHaveLength(2);
		expect(stop).toHaveBeenCalledTimes(1);
		opened[1]();
		await again;
		feeds[1](frame);
		expect(heard).toHaveBeenCalledTimes(1);
	});

	it('reports a mic lost mid-run once, and lets it go', async () => {
		const { mic, opened, feeds, stop, die, frame, lost } = slow();
		const started = mic.createTracker().start(() => {});
		opened[0]();
		await started;
		feeds[0](frame);
		expect(lost).not.toHaveBeenCalled();
		die();
		feeds[0](frame);
		feeds[0](frame);
		expect(lost).toHaveBeenCalledTimes(1);
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it('swaps a silenced mic without ending the run', async () => {
		const { mic, opened, feeds, stall, lost, frame } = slow();
		const heard = vi.fn();
		const started = mic.createTracker().start(heard);
		opened[0]();
		await started;
		stall();
		feeds[0](frame);
		expect(feeds).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(REOPEN_EVERY_MS);
		feeds[0](frame);
		expect(feeds).toHaveLength(2);
		opened[1]();
		await vi.advanceTimersByTimeAsync(0);
		feeds[1](frame);
		expect(feeds).toHaveLength(2);
		expect(heard).toHaveBeenCalledTimes(3);
		expect(lost).not.toHaveBeenCalled();
	});
});
