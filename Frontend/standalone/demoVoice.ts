// A made-up singer for looking at the game without a microphone: follows the
// soprano line with some vibrato, scoops, and a wrong note now and then.

import { midiToFrequency } from '$lib/audio/pitch/notes';
import type { ParsedMIDI } from '$lib/midi/types';
import type { PitchTracker } from '$lib/practice/pitchMode';

export function demoVoice(parsed: ParsedMIDI, player: { readonly positionMs: number }): PitchTracker {
	const soprano = parsed.parts.find((part) => part.base === 'soprano')?.id;
	const notes = parsed.notes.filter((note) => note.partId === soprano).sort((a, b) => a.startMs - b.startMs);
	let frame = 0;
	return {
		async start(onFrame) {
			const tick = (timeMs: number) => {
				// A little behind the music, as a real microphone reports.
				const at = player.positionMs - 100;
				const index = notes.findIndex((n) => at >= n.startMs && at < n.startMs + n.durationMs - 50);
				let frequency: number | null = null;
				if (index >= 0) {
					const { pitch, startMs } = notes[index];
					const into = at - startMs;
					const slip = index % 11 === 7 ? 2 : index % 6 === 4 ? -0.45 : 0.04;
					frequency = midiToFrequency(pitch + slip - 0.9 * Math.exp(-into / 45) + 0.12 * Math.sin(timeMs / 30));
				}
				onFrame({ timeMs, frequency, confidence: frequency === null ? 0 : 0.95 });
				frame = requestAnimationFrame(tick);
			};
			frame = requestAnimationFrame(tick);
		},
		stop: () => cancelAnimationFrame(frame),
		inputLatencyMs: () => 40
	};
}
