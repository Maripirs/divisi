// Gets an audio context going, for real. After a page has been in the
// background, iOS can leave a context 'interrupted' with a `resume()` that
// never settles, or call it 'running' while its clock stands still.

/** How long one attempt gets. Bluetooth can take a good second to wake. */
export const WAKE_MS = 1_500;
const LOOK_MS = 20;

type Wakeable = Pick<AudioContext, 'currentTime' | 'resume' | 'suspend'> & { readonly state: string };

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function ticking(context: Wakeable, forMs: number): Promise<boolean> {
	const from = context.currentTime;
	for (let waited = 0; waited < forMs; waited += LOOK_MS) {
		await wait(LOOK_MS);
		if (context.state === 'running' && context.currentTime > from) return true;
	}
	return false;
}

/** Resolves true once the context's clock moves, false when it will not.
 * Calls `resume` before anything else, so inside a tap it still counts as the
 * tap's own doing. */
export async function wakeContext(context: Wakeable): Promise<boolean> {
	if (context.state !== 'running') void context.resume().catch(() => {});
	if (await ticking(context, WAKE_MS)) return true;
	// Stuck: turning it off and on again frees some.
	void context.suspend().catch(() => {});
	void context.resume().catch(() => {});
	return ticking(context, WAKE_MS);
}
