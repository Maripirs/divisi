// A small Web Audio stand-in for `MidiPlayer`: soft organ-like voices, no
// soundfont or worklet, so the page is self-contained. Like `MidiPlayer` it
// sounds through an `<audio>` element, which is what keeps music going on a
// minimized or locked phone.

import { wakeContext } from '$lib/audio/wakeContext';
import type { MixPart, ParsedMIDI } from '$lib/midi/types';
import { midiToFrequency } from '$lib/audio/pitch/notes';

/** Minimized, timers may come only once a second. */
const AHEAD_S = 2.5;
const EVERY_MS = 150;

interface Sound {
	readonly startMs: number;
	readonly durationMs: number;
	readonly midi: number;
	readonly part: MixPart;
}

export class SimplePlayer {
	readonly baseBPM: number;
	readonly duration: number;
	tempoBPM: number;
	isPlaying = false;
	readonly #sounds: Sound[];
	readonly #volumes = new Map<MixPart, number>();
	#audio: { context: AudioContext; out: AudioNode; wave: PeriodicWave; parts: Map<MixPart, GainNode> } | null = null;
	#restMs = 0;
	#startedAt = 0;
	/** A `play()` waiting for the audio to wake up; `pause()` calls it off. */
	#starting: { done: Promise<void> } | null = null;
	#next = 0;
	#timer: ReturnType<typeof setInterval> | undefined;
	#live = new Set<OscillatorNode>();
	#element: HTMLAudioElement | null = null;
	/** The page went out of sight since the audio context was made. */
	#wasHidden = false;

	constructor(parsed: ParsedMIDI) {
		this.baseBPM = this.tempoBPM = parsed.tempoBPM;
		const accompaniment = parsed.parts.find((part) => part.base === 'accompaniment')?.id ?? 'accompaniment';
		this.#sounds = [
			...parsed.notes.map((n) => ({ startMs: n.startMs, durationMs: n.durationMs, midi: n.pitch, part: n.partId })),
			...parsed.backingNotes.map((n) => ({ startMs: n.startMs, durationMs: n.durationMs, midi: n.pitch, part: accompaniment }))
		].sort((a, b) => a.startMs - b.startMs);
		if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => (this.#wasHidden ||= document.hidden));
		this.duration = this.#sounds.reduce((end, s) => Math.max(end, s.startMs + s.durationMs), 0);
	}

	get #rate(): number {
		return this.tempoBPM / this.baseBPM;
	}

	get positionMs(): number {
		if (!this.isPlaying || !this.#audio) return this.#restMs;
		return Math.min(this.duration, Math.max(this.#restMs, this.#restMs + (this.#audio.context.currentTime - this.#startedAt) * 1000 * this.#rate));
	}

	get outputLatencyMs(): number | null {
		const context = this.#audio?.context;
		const s = (context?.baseLatency ?? 0) + (context?.outputLatency ?? 0);
		return s > 0 ? s * 1000 : null;
	}

	#ensure() {
		if (this.#audio) return this.#audio;
		const context = new AudioContext();
		// A call or Siri takes the audio without hiding the page.
		context.onstatechange = () => {
			if (context === this.#audio?.context && context.state !== 'running') this.pause();
		};
		const out = context.createDynamicsCompressor();
		this.#wasHidden = typeof document !== 'undefined' && document.hidden;
		out.connect(this.#output(context));
		const wave = context.createPeriodicWave(new Float32Array([0, 1, 0.45, 0.3, 0.12, 0.08, 0.04]), new Float32Array(7));
		this.#audio = { context, out, wave, parts: new Map() };
		return this.#audio;
	}

	#output(context: AudioContext): AudioNode {
		if (typeof document === 'undefined') return context.destination;
		if (!this.#element) {
			this.#element = document.createElement('audio');
			this.#element.style.display = 'none';
			this.#element.setAttribute('playsinline', '');
			// Paused from outside: the lock screen, a call, unplugged headphones.
			this.#element.onpause = () => this.pause();
			document.body.appendChild(this.#element);
		}
		const bridge = context.createMediaStreamDestination();
		this.#element.srcObject = bridge.stream;
		return bridge;
	}

	/** Wakes the output. Inside a tap when it can be, as iOS asks. */
	#wake(): AudioContext {
		const { context } = this.#ensure();
		if (this.#element?.paused) void this.#element.play().catch(() => {});
		if (context.state !== 'running') void context.resume().catch(() => {});
		return context;
	}

	/** Drops the audio context: the next sound makes a new one. iOS may not
	 * give an old one back after the page has been in the background. */
	#discard(): void {
		this.pause();
		const old = this.#audio?.context;
		this.#audio = null;
		void old?.close().catch(() => {});
	}

	unlock(): void {
		if (this.#wasHidden && !document.hidden && !this.isPlaying) this.#discard();
		this.#wake();
	}

	async play(): Promise<void> {
		if (this.isPlaying) return;
		if (this.#starting) return this.#starting.done;
		const start = { done: Promise.resolve() };
		this.#starting = start;
		start.done = this.#start(start).finally(() => {
			if (this.#starting === start) this.#starting = null;
		});
		return start.done;
	}

	async #start(start: { done: Promise<void> }): Promise<void> {
		let awake = await wakeContext(this.#wake());
		if (this.#starting !== start) return;
		if (!awake) {
			this.#discard();
			this.#starting = start;
			awake = await wakeContext(this.#wake());
			if (this.#starting !== start || !awake) return;
		}
		const { context } = this.#ensure();
		this.#startedAt = context.currentTime + 0.05;
		this.#next = this.#sounds.findIndex((s) => s.startMs + s.durationMs > this.#restMs + 1);
		if (this.#next < 0) this.#next = this.#sounds.length;
		this.isPlaying = true;
		this.#schedule();
		this.#timer = setInterval(() => this.#schedule(), EVERY_MS);
	}

	#schedule(): void {
		const { context } = this.#audio!;
		for (; this.#next < this.#sounds.length; this.#next++) {
			const sound = this.#sounds[this.#next];
			const at = this.#startedAt + (sound.startMs - this.#restMs) / 1000 / this.#rate;
			if (at > context.currentTime + AHEAD_S) break;
			const end = at + sound.durationMs / 1000 / this.#rate;
			const from = Math.max(at, this.#startedAt, context.currentTime);
			if (end > from + 0.03) this.#sound(sound.midi, from, end, this.#bus(sound.part), 0.16);
		}
	}

	#bus(part: MixPart): GainNode {
		const { context, out, parts } = this.#audio!;
		let bus = parts.get(part);
		if (!bus) {
			bus = context.createGain();
			bus.gain.value = this.#volumes.get(part) ?? 0.6;
			bus.connect(out);
			parts.set(part, bus);
		}
		return bus;
	}

	#sound(midi: number, from: number, to: number, into: AudioNode, level: number): void {
		const { context, wave } = this.#audio!;
		const osc = context.createOscillator();
		osc.setPeriodicWave(wave);
		osc.frequency.value = midiToFrequency(midi);
		const gain = context.createGain();
		gain.gain.setValueAtTime(0, from);
		gain.gain.linearRampToValueAtTime(level, from + 0.02);
		gain.gain.setTargetAtTime(level * 0.65, from + 0.02, 0.4);
		gain.gain.setTargetAtTime(0, Math.max(from + 0.02, to - 0.03), 0.03);
		osc.connect(gain).connect(into);
		osc.start(from);
		osc.stop(to + 0.2);
		this.#live.add(osc);
		osc.onended = () => {
			this.#live.delete(osc);
			gain.disconnect();
		};
	}

	pause(): void {
		this.#starting = null;
		if (!this.isPlaying) return;
		this.#restMs = this.positionMs;
		this.isPlaying = false;
		clearInterval(this.#timer);
		for (const osc of this.#live) osc.stop();
	}

	seek(ms: number): void {
		const playing = this.isPlaying || this.#starting !== null;
		this.pause();
		this.#restMs = Math.min(this.duration, Math.max(0, ms));
		if (playing) void this.play();
	}

	setTempo(bpm: number): void {
		const playing = this.isPlaying || this.#starting !== null;
		this.pause();
		this.tempoBPM = bpm;
		if (playing) void this.play();
	}

	setPartVolume(part: MixPart, volume: number): void {
		this.#volumes.set(part, volume);
		const bus = this.#audio?.parts.get(part);
		if (bus) bus.gain.value = volume;
	}

	previewNote(midi: number): void {
		this.#wake();
		const { context, out } = this.#ensure();
		this.#sound(midi, context.currentTime + 0.01, context.currentTime + 0.7, out, 0.22);
	}

	click(accent: boolean): void {
		const { context, out } = this.#ensure();
		const at = context.currentTime;
		const osc = context.createOscillator();
		const gain = context.createGain();
		osc.frequency.value = accent ? 1600 : 1100;
		gain.gain.setValueAtTime(0.35, at);
		gain.gain.exponentialRampToValueAtTime(0.001, at + 0.06);
		osc.connect(gain).connect(out);
		osc.start(at);
		osc.stop(at + 0.07);
	}
}
