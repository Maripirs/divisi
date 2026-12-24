import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cancelSteadyFrame, requestSteadyFrame } from './frameClock';

let frames: Map<number, (t: number) => void>;
beforeEach(() => {
	vi.useFakeTimers();
	frames = new Map();
	let id = 0;
	vi.stubGlobal('requestAnimationFrame', (callback: (t: number) => void) => (frames.set(++id, callback), id));
	vi.stubGlobal('cancelAnimationFrame', (one: number) => frames.delete(one));
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it('uses the animation frame while there is one', () => {
	const callback = vi.fn();
	const id = requestSteadyFrame(callback);
	frames.get(id)!(16);
	vi.advanceTimersByTime(1000);
	expect(callback).toHaveBeenCalledExactlyOnceWith(16);
});

it('goes on without animation frames', () => {
	const callback = vi.fn();
	requestSteadyFrame(callback);
	vi.advanceTimersByTime(100);
	expect(callback).toHaveBeenCalledTimes(1);
	expect(frames.size).toBe(0);
});

it('can be cancelled', () => {
	const callback = vi.fn();
	cancelSteadyFrame(requestSteadyFrame(callback));
	vi.advanceTimersByTime(1000);
	expect(callback).not.toHaveBeenCalled();
	expect(frames.size).toBe(0);
});
