import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('$app/environment', () => ({ browser: false }));

import { MidiPlayer } from './player';
import { SimplePlayer } from '../../../standalone/simplePlayer';
import type { ParsedMIDI } from '$lib/midi/types';

/** An audio context that wakes up only when told to, as a phone's may. */
function sleepy() {
	let wake = () => {};
	const waiting: (() => void)[] = [];
	const context = {
		state: 'suspended',
		get currentTime() {
			return context.state === 'running' ? performance.now() / 1000 : 0;
		},
		suspend: async () => {},
		resume: vi.fn(() => (context.state === 'running' ? Promise.resolve() : new Promise<void>((resolve) => waiting.push(resolve))))
	};
	wake = () => {
		context.state = 'running';
		for (const resolve of waiting.splice(0)) resolve();
	};
	return { context, wake };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('MidiPlayer: pausing while the audio wakes up', () => {
	function make() {
		const { context, wake } = sleepy();
		const synth = { seekPlayer: vi.fn(), playPlayer: vi.fn(async () => {}), stopPlayer: vi.fn() };
		const audioEl = { paused: true, play: vi.fn(async () => void (audioEl.paused = false)), pause: vi.fn(() => void (audioEl.paused = true)), addEventListener: () => {} };
		const player = Reflect.construct(MidiPlayer, [context, synth, null, audioEl]) as MidiPlayer;
		return { player, synth, audioEl, wake };
	}

	it('stays paused', async () => {
		const { player, synth, audioEl, wake } = make();
		const started = player.play();
		player.pause();
		wake();
		await started;
		expect(player.isPlaying).toBe(false);
		expect(synth.playPlayer).not.toHaveBeenCalled();
		expect(audioEl.paused).toBe(true);
	});

	it('plays once when paused and played again meanwhile', async () => {
		const { player, synth, wake } = make();
		const first = player.play();
		player.pause();
		const second = player.play();
		wake();
		await Promise.all([first, second]);
		expect(player.isPlaying).toBe(true);
		expect(synth.playPlayer).toHaveBeenCalledTimes(1);
		expect(synth.stopPlayer).not.toHaveBeenCalled();
	});

	it('starts once for two calls, and both wait for it', async () => {
		const { player, synth, wake } = make();
		const both = Promise.all([player.play(), player.play()]);
		wake();
		await both;
		expect(player.isPlaying).toBe(true);
		expect(synth.playPlayer).toHaveBeenCalledTimes(1);
	});
});

describe('MidiPlayer: headphones', () => {
	const list = [
		{ kind: 'audioinput', deviceId: 'phone' },
		{ kind: 'audioinput', deviceId: 'buds' }
	];
	function make() {
		let devices = list;
		vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: async () => devices, addEventListener: () => {}, removeEventListener: () => {} } });
		const context = {
			state: 'running',
			baseLatency: 0,
			outputLatency: 0.17,
			get currentTime() {
				return Date.now() / 1000;
			}
		};
		const synth = { seekPlayer: vi.fn(), playPlayer: vi.fn(async () => {}), stopPlayer: vi.fn() };
		let onpause = () => {};
		const audioEl = { paused: true, play: async () => void (audioEl.paused = false), pause: () => void (audioEl.paused = true), addEventListener: (_: string, listener: () => void) => void (onpause = listener) };
		const player = Reflect.construct(MidiPlayer, [context, synth, null, audioEl]) as MidiPlayer;
		const play = async () => {
			const started = player.play();
			await vi.advanceTimersByTimeAsync(3_000);
			await started;
		};
		return { player, synth, context, audioEl, play, unplug: () => (devices = list.slice(0, 1)), event: () => onpause() };
	}
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('stops when they are unplugged, and plays again when asked', async () => {
		const { player, synth, audioEl, play, unplug } = make();
		await play();
		expect(player.isPlaying).toBe(true);
		unplug();
		await vi.advanceTimersByTimeAsync(500);
		expect(player.isPlaying).toBe(false);
		expect(player.headphonesLost).toBe(true);
		expect(synth.stopPlayer).toHaveBeenCalled();
		expect(audioEl.paused).toBe(true);
		await play();
		expect(player.isPlaying).toBe(true);
		expect(player.headphonesLost).toBe(false);
	});

	it('stops when Bluetooth falls back to the speaker', async () => {
		const { player, context, play } = make();
		await play();
		context.outputLatency = 0.01;
		await vi.advanceTimersByTimeAsync(1_000);
		expect(player.isPlaying).toBe(false);
	});

	it('follows a pause from outside, but not the late echo of its own', async () => {
		const { player, audioEl, play, event } = make();
		await play();
		event();
		expect(player.isPlaying).toBe(true);
		audioEl.paused = true;
		event();
		expect(player.isPlaying).toBe(false);
	});
});

describe('SimplePlayer: pausing while the audio wakes up', () => {
	function make() {
		const { context, wake } = sleepy();
		const node = () => ({ connect: (to: unknown) => to, gain: { value: 0 } });
		Object.assign(context, { createDynamicsCompressor: node, createPeriodicWave: () => ({}), createGain: node });
		vi.stubGlobal('AudioContext', function () {
			return context;
		});
		const player = new SimplePlayer({ tempoBPM: 60, parts: [], notes: [], backingNotes: [] } as unknown as ParsedMIDI);
		return { player, wake };
	}

	it('stays paused', async () => {
		const { player, wake } = make();
		const started = player.play();
		player.pause();
		wake();
		await started;
		expect(player.isPlaying).toBe(false);
	});

	it('leaves no timer behind after two calls', async () => {
		const set = vi.spyOn(globalThis, 'setInterval');
		const { player, wake } = make();
		const both = Promise.all([player.play(), player.play()]);
		wake();
		await both;
		await settle();
		expect(player.isPlaying).toBe(true);
		expect(set).toHaveBeenCalledTimes(1);
		player.pause();
		set.mockRestore();
	});
});
