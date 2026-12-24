import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROUTE_POLL_MS, watchAudioRoute } from './routeWatch';

type Device = { kind: string; deviceId: string };
const phone: Device = { kind: 'audioinput', deviceId: 'phone' };
const buds: Device = { kind: 'audioinput', deviceId: 'buds' };

describe('watchAudioRoute', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	function make(list: Device[], latency: number | null = null) {
		const state = { list, latency, fail: false };
		let changed: (() => void) | null = null;
		const onLost = vi.fn();
		const stop = watchAudioRoute({
			onLost,
			outputLatencyMs: () => state.latency,
			devices: {
				enumerateDevices: async () => {
					if (state.fail) throw new Error('no');
					return state.list as MediaDeviceInfo[];
				},
				addEventListener: (_: string, listener: unknown) => void (changed = listener as () => void),
				removeEventListener: () => void (changed = null)
			}
		});
		return { state, onLost, stop, change: () => changed?.(), polls: (n: number) => vi.advanceTimersByTimeAsync(ROUTE_POLL_MS * n) };
	}

	it('reports headphones leaving at once, and only once', async () => {
		const { state, onLost, change, polls } = make([phone, buds]);
		await polls(4);
		state.list = [phone];
		change();
		await vi.advanceTimersByTimeAsync(0);
		expect(onLost).toHaveBeenCalledExactlyOnceWith('device');
		await polls(10);
		expect(onLost).toHaveBeenCalledTimes(1);
	});

	it('notices without the event, soon after', async () => {
		const { state, onLost, polls } = make([phone, buds]);
		await polls(4);
		state.list = [phone];
		await polls(1);
		expect(onLost).toHaveBeenCalledTimes(1);
	});

	it('ignores the list filling in, new headphones, cameras and errors', async () => {
		const { state, onLost, polls } = make([{ kind: 'audioinput', deviceId: 'default' }]);
		await polls(1);
		state.list = [phone, { kind: 'videoinput', deviceId: 'front' }];
		await polls(5);
		state.list = [phone, buds];
		await polls(1);
		state.list = [];
		await polls(1);
		state.fail = true;
		await polls(1);
		expect(onLost).not.toHaveBeenCalled();
	});

	it('hears Bluetooth hand over to the speaker by its latency', async () => {
		const { state, onLost, polls } = make([phone], 170);
		await polls(10);
		state.latency = 150;
		await polls(10);
		expect(onLost).not.toHaveBeenCalled();
		state.latency = 15;
		await polls(2);
		expect(onLost).toHaveBeenCalledExactlyOnceWith('latency');
	});

	it('says nothing once stopped', async () => {
		const { state, onLost, stop, polls } = make([phone, buds]);
		await polls(1);
		stop();
		state.list = [phone];
		await polls(5);
		expect(onLost).not.toHaveBeenCalled();
	});
});
