import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAKE_MS, wakeContext } from './wakeContext';

describe('wakeContext', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	/** A context that starts on the nth `resume`, or never. */
	function make(startsOn: number, state = 'interrupted') {
		let resumes = 0;
		let went = startsOn === 0 ? Date.now() : null;
		const context = {
			get state() {
				return went === null ? state : 'running';
			},
			get currentTime() {
				return went === null ? 5 : 5 + (Date.now() - went) / 1000;
			},
			resume: vi.fn(() => {
				if (++resumes === startsOn) went = Date.now();
				return new Promise<void>(() => {});
			}),
			suspend: vi.fn(() => Promise.resolve())
		};
		return context;
	}
	async function result(context: ReturnType<typeof make>) {
		const woke = wakeContext(context);
		await vi.advanceTimersByTimeAsync(WAKE_MS * 2 + 100);
		return woke;
	}

	it('leaves a running one alone', async () => {
		const context = make(0);
		expect(await result(context)).toBe(true);
		expect(context.resume).not.toHaveBeenCalled();
	});
	it('does not wait on a resume that never settles', async () => {
		expect(await result(make(1))).toBe(true);
	});
	it('restarts one that says it runs with its clock stopped', async () => {
		const context = make(1, 'running');
		expect(await result(context)).toBe(true);
		expect(context.suspend).toHaveBeenCalledTimes(1);
	});
	it('gives up on a dead one', async () => {
		expect(await result(make(99))).toBe(false);
	});
});
