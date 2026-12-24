// What this phone tells a web page about its audio devices, for working out
// how it announces that headphones were unplugged. Stays on the page.

export const audioLog = $state({ lines: [] as string[] });

const began = performance.now();
const add = (text: string) => {
	audioLog.lines = [...audioLog.lines.slice(-17), `${((performance.now() - began) / 1000).toFixed(1)}s ${text}`];
};

/** Records changes until the returned function is called. */
export function recordAudio(player: { readonly outputLatencyMs: number | null; readonly isPlaying: boolean }): () => void {
	let before = '';
	let latency = -1;
	let playing = false;
	const look = async () => {
		if (player.isPlaying !== playing) add((playing = player.isPlaying) ? 'music plays' : 'music stops');
		const ms = Math.round(player.outputLatencyMs ?? 0);
		if (Math.abs(ms - latency) >= 10) add(`delay ${(latency = ms)} ms`);
		const list = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
		const now = list
			.filter((d) => d.kind !== 'videoinput')
			.map((d) => `${d.kind === 'audioinput' ? 'in' : 'out'}: ${d.label || '(no name)'}`)
			.join(', ');
		if (now !== before) add(`devices ${(before = now) || 'none'}`);
	};
	const changed = () => {
		add('devicechange');
		void look();
	};
	const shown = () => add(document.hidden ? 'page hidden' : 'page back');
	document.addEventListener('visibilitychange', shown);
	navigator.mediaDevices?.addEventListener('devicechange', changed);
	const timer = setInterval(look, 300);
	return () => {
		clearInterval(timer);
		document.removeEventListener('visibilitychange', shown);
		navigator.mediaDevices?.removeEventListener('devicechange', changed);
	};
}
