// Animation frames that keep coming while the page is minimized or the phone
// is locked, when `requestAnimationFrame` stops. The browser slows the timers
// down then (often to one a second): enough to notice the end of a loop.

const HIDDEN_FRAME_MS = 100;

const timers = new Map<number, ReturnType<typeof setTimeout>>();

/** Calls back once, at the next frame or after a short wait without one. */
export function requestSteadyFrame(callback: (timeMs: number) => void): number {
	const id = requestAnimationFrame((timeMs) => {
		clearTimeout(timers.get(id));
		if (timers.delete(id)) callback(timeMs);
	});
	timers.set(
		id,
		setTimeout(() => {
			cancelAnimationFrame(id);
			if (timers.delete(id)) callback(performance.now());
		}, HIDDEN_FRAME_MS)
	);
	return id;
}

export function cancelSteadyFrame(id: number): void {
	cancelAnimationFrame(id);
	clearTimeout(timers.get(id));
	timers.delete(id);
}
