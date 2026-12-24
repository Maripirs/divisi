// Notices that the headphones went away while music plays, so the page can
// pause instead of carrying on out loud. A native player is told by the
// system; a web page is not, so this watches what does change:
// - a device leaving the browser's list (`devicechange`, and a poll because
//   some iOS versions change the list without the event). The list names
//   devices only once the microphone is allowed, and may hold only inputs, so
//   headphones without a microphone can be missing from it;
// - the output latency falling by more than a wire or a speaker can explain,
//   which is Bluetooth handing over to the speaker.
// Connecting something is never a reason to stop.

export interface RouteWatchOptions {
	/** Called once, when an output or input in use is gone. */
	onLost: (why: 'device' | 'latency') => void;
	outputLatencyMs?: () => number | null;
	/** `navigator.mediaDevices`, unless a test brings its own. */
	devices?: Pick<MediaDevices, 'enumerateDevices' | 'addEventListener' | 'removeEventListener'>;
}

export const ROUTE_POLL_MS = 200;
/** The least fall in output latency that means Bluetooth has gone. */
export const BLUETOOTH_DROP_MS = 60;
/** Polls before the latency counts as settled, and that a fall must last. */
const SETTLE_POLLS = 8;
const FALL_POLLS = 2;
/** Opening the microphone itself changes the list on iOS, so what is there is
 * only taken as given after this many polls. */
const LIST_POLLS = 3;

/** Starts watching, best once the microphone is open. Returns how to stop. */
export function watchAudioRoute(options: RouteWatchOptions): () => void {
	const devices = options.devices ?? (typeof navigator === 'undefined' ? undefined : navigator.mediaDevices);
	const known = new Set<string>();
	const latencies: number[] = [];
	let low = 0;
	let polls = 0;
	let stopped = false;

	const stop = () => {
		stopped = true;
		clearInterval(timer);
		devices?.removeEventListener?.('devicechange', look);
	};
	const lost = (why: 'device' | 'latency') => {
		if (stopped) return;
		stop();
		options.onLost(why);
	};

	async function look(): Promise<void> {
		if (!devices?.enumerateDevices) return;
		try {
			const list = await devices.enumerateDevices();
			// Without permission yet, devices have no id to know them by.
			const now = new Set(list.filter((d) => d.deviceId && d.kind !== 'videoinput').map((d) => `${d.kind}:${d.deviceId}`));
			// An empty list is permission gone or a hiccup, not every device.
			if (now.size === 0) return;
			if (polls < LIST_POLLS) known.clear();
			for (const id of known) if (!now.has(id)) return lost('device');
			for (const id of now) known.add(id);
		} catch {
			// No list to compare: the other signs remain.
		}
	}

	function listen(): void {
		const latency = options.outputLatencyMs?.() ?? null;
		if (latency === null) return;
		if (latencies.length < SETTLE_POLLS) {
			latencies.push(latency);
			return;
		}
		const usual = [...latencies].sort((a, b) => a - b)[SETTLE_POLLS >> 1];
		low = usual - latency >= BLUETOOTH_DROP_MS ? low + 1 : 0;
		if (low >= FALL_POLLS) lost('latency');
	}

	devices?.addEventListener?.('devicechange', look);
	const timer = setInterval(() => {
		polls++;
		listen();
		if (!stopped) void look();
	}, ROUTE_POLL_MS);
	void look();
	return stop;
}
