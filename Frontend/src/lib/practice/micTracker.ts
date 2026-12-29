// The sing game's mic tracker: opens the microphone, runs the YIN detector
// (Slice 5) on each animation frame, and reports the nearest note, how many
// cents off it the singer is, and the detector's confidence.
//
// The mic is opened only inside `start()`, which the UI must call from a user
// gesture (browsers require one for `getUserMedia` and for resuming an
// `AudioContext`, and asking on page load would be rude). Constructing a
// tracker touches nothing. Note `getUserMedia` needs a secure context: HTTPS,
// or localhost in dev.
//
// Every browser dependency (getUserMedia, the AudioContext, the frame
// scheduler) is injectable, and typed as the narrow slice this module uses,
// so unit tests drive it with a fake stream and a manual frame clock. The
// defaults use the real browser APIs.

import { detectPitch, yinLagRange, type YinOptions } from '$lib/audio/pitch/yin';
import { cancelSteadyFrame, requestSteadyFrame } from './frameClock';
import { nearestNote, DEFAULT_A4_HZ } from '$lib/audio/pitch/notes';
import { probe } from '$lib/audio/probeLog';

/** One tracker reading. With no pitch (silence, noise) every pitch field is
 * null and `confidence` is 0. */
export interface MicReading {
	/** From the frame clock (ms), so the pitch session can time holds. */
	timeMs: number;
	/** Hz, or null when no pitch was found. */
	frequency: number | null;
	/** Detector confidence in [0, 1]. */
	confidence: number;
	/** Nearest equal-tempered MIDI note. */
	midi: number | null;
	/** Its name with octave, e.g. "A4", "C#5". */
	noteName: string | null;
	/** Signed offset from that note, negative = flat, in [-50, 50]. */
	cents: number | null;
	/** Loudness of the frame after the rumble filter: RMS, full scale 1. */
	level: number;
}

export interface MicTrack {
	stop(): void;
	/** 'ended' once the mic is taken away for good. */
	readonly readyState?: string;
	/** True while the system keeps the mic's sound to itself. */
	readonly muted?: boolean;
	/** A real `MediaStreamTrack` reports its input latency (seconds) as
	 * `latency` here on some browsers; optional so fakes can leave it out. */
	getSettings?(): object;
}
export interface MicStream {
	getTracks(): MicTrack[];
}
export interface MicSourceNode {
	connect(destination: MicAnalyserNode | MicFilterNode): unknown;
	disconnect(): void;
}
/** A filter between the mic and the analyser. */
export interface MicFilterNode {
	type: string;
	readonly frequency: { value: number };
	connect(destination: MicAnalyserNode): unknown;
	disconnect(): void;
}
export interface MicAnalyserNode {
	fftSize: number;
	getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void;
	disconnect(): void;
}
export interface MicAudioContext {
	readonly sampleRate: number;
	createMediaStreamSource(stream: MicStream): MicSourceNode;
	createAnalyser(): MicAnalyserNode;
	createBiquadFilter?(): MicFilterNode;
	/** iOS may start a context 'suspended', and stops it ('interrupted') for
	 * a call or a change of audio route. */
	readonly state?: string;
	resume?(): Promise<void>;
	close(): Promise<void>;
}

export interface MicTrackerDeps {
	getUserMedia(constraints: MediaStreamConstraints): Promise<MicStream>;
	/** Called when the tracker should own its context (closed on stop). */
	createAudioContext(): MicAudioContext;
	/** Use a shared context instead; the tracker then never closes it. */
	audioContext?: MicAudioContext;
	/** Schedules the next frame; the callback gets a timestamp in ms. */
	requestFrame(callback: (timeMs: number) => void): number;
	cancelFrame(id: number): void;
	/** Whether the page is out of sight, where a silenced mic is normal. */
	hidden?(): boolean;
}

export interface MicTrackerOptions {
	/** Samples per detection frame. 2048 at 48 kHz is ~43 ms, enough for
	 * several periods of a bass's low E2. Must be a power of two. */
	frameSize?: number;
	a4?: number;
	yin?: Omit<YinOptions, 'buffer'>;
	/** The browser's echo cancellation, off by default: it can bend a sung
	 * pitch. Sing-along turns it on, since its playback runs while the mic
	 * listens and a speaker would otherwise be scored as the singer. Noise
	 * suppression and auto gain stay off either way: both wreck pitch. */
	echoCancellation?: boolean;
}

/** What a sung frame needs from the detector. Automatic gain is off, so a
 * phone's mic is quiet: soft singing at arm's length sits well under the
 * detector's own 0.01 silence level. YIN itself turns noise away. The looser
 * threshold keeps a voice in cabin or street noise, and matches the 0.8
 * confidence the sessions ask for. */
export const VOICE_YIN = { threshold: 0.2, silenceRms: 0.002 } as const;
/** Rumble below any singer (engines, handling, wind) is cut before detection. */
export const RUMBLE_CUTOFF_HZ = 75;
/** How often a context that is not running is asked to resume. */
const RESUME_EVERY_MS = 500;
/** A context that has not come back after this long is given up on. */
const ASLEEP_MS = 2_000;
/** So is a mic the system has muted this long; one may start out muted. */
const MUTED_MS = 1_000;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** "A4" for 69, "C4" for 60. */
export function midiNoteName(midi: number): string {
	return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function browserDeps(): MicTrackerDeps {
	return {
		getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
		createAudioContext: () => new AudioContext() as unknown as MicAudioContext,
		requestFrame: requestSteadyFrame,
		cancelFrame: cancelSteadyFrame,
		hidden: () => typeof document !== 'undefined' && document.hidden
	};
}

export class MicTracker {
	private readonly deps: MicTrackerDeps;
	private readonly frameSize: number;
	private readonly a4: number;
	private readonly yin: Omit<YinOptions, 'buffer'>;
	private readonly echoCancellation: boolean;

	private stream: MicStream | null = null;
	private context: MicAudioContext | null = null;
	private ownsContext = false;
	private source: MicSourceNode | null = null;
	private filter: MicFilterNode | null = null;
	private lastResumeMs = -Infinity;
	private asleepSinceMs: number | null = null;
	private asleep = false;
	private mutedSinceMs: number | null = null;
	private muted = false;
	private analyser: MicAnalyserNode | null = null;
	private frameId: number | null = null;
	private samples: Float32Array<ArrayBuffer> | null = null;
	private scratch: Float32Array | undefined;
	/** Bumped on every start/stop so a stop during a pending getUserMedia
	 * wins and the late stream is released. */
	private generation = 0;

	constructor(
		private readonly onReading: (reading: MicReading) => void,
		deps: Partial<MicTrackerDeps> = {},
		options: MicTrackerOptions = {}
	) {
		// browserDeps only touches browser globals when a dep is called.
		this.deps = { ...browserDeps(), ...deps };
		this.frameSize = options.frameSize ?? 2048;
		this.a4 = options.a4 ?? DEFAULT_A4_HZ;
		this.yin = { ...VOICE_YIN, ...options.yin };
		this.echoCancellation = options.echoCancellation ?? false;
	}

	get running(): boolean {
		return this.frameId !== null;
	}

	/** 'ended': the mic was taken away for good (headphones unplugged).
	 * 'stalled': still there but silenced, by the system or by an audio context
	 * that will not wake; a fresh one should work. */
	get health(): 'ok' | 'stalled' | 'ended' {
		if (this.stream?.getTracks().some((track) => track.readyState === 'ended')) return 'ended';
		return this.asleep || this.muted ? 'stalled' : 'ok';
	}

	/** How late a reading reports the sound it heard, in ms: the mic track's
	 * own `latency` setting where the browser reports one, plus half a
	 * detection frame (the detector sees the last `frameSize` samples, so a
	 * reading describes, on average, the sound from half a frame ago). Null
	 * while not running. */
	get inputLatencyMs(): number | null {
		if (!this.stream || !this.context) return null;
		const windowMs = (this.frameSize / this.context.sampleRate / 2) * 1000;
		let trackMs = 0;
		for (const track of this.stream.getTracks()) {
			const latency = (track.getSettings?.() as { latency?: unknown } | undefined)?.latency;
			if (typeof latency === 'number' && Number.isFinite(latency) && latency > 0) trackMs = Math.max(trackMs, latency * 1000);
		}
		return trackMs + windowMs;
	}

	/** Opens the mic and starts reporting. Call from a user gesture. Rejects
	 * if permission is denied or no mic exists (the caller maps the error
	 * to its prompt / denied / unavailable UI). */
	async start(): Promise<void> {
		if (this.stream) return;
		const generation = ++this.generation;
		const stream = await this.deps.getUserMedia({
			audio: { echoCancellation: this.echoCancellation, noiseSuppression: false, autoGainControl: false }
		});
		if (generation !== this.generation) {
			for (const track of stream.getTracks()) track.stop();
			return;
		}
		this.stream = stream;
		this.ownsContext = !this.deps.audioContext;
		this.context = this.deps.audioContext ?? this.deps.createAudioContext();
		this.analyser = this.context.createAnalyser();
		this.analyser.fftSize = this.frameSize;
		this.source = this.context.createMediaStreamSource(stream);
		this.filter = this.context.createBiquadFilter?.() ?? null;
		if (this.filter) {
			this.filter.type = 'highpass';
			this.filter.frequency.value = RUMBLE_CUTOFF_HZ;
			this.source.connect(this.filter);
			this.filter.connect(this.analyser);
		} else this.source.connect(this.analyser);
		this.lastResumeMs = -Infinity;
		this.asleepSinceMs = null;
		this.asleep = false;
		this.mutedSinceMs = null;
		this.muted = false;
		this.samples = new Float32Array(this.frameSize);
		this.scratch = new Float32Array(yinLagRange(this.frameSize, this.context.sampleRate, this.yin).maxLag + 1);
		this.frameId = this.deps.requestFrame(this.tick);
		probe('mic.start', { sampleRate: this.context.sampleRate, echoCancellation: this.echoCancellation, ownsContext: this.ownsContext });
	}

	/** Stops the mic and releases everything. Safe to call more than once. */
	stop(): void {
		if (this.stream) probe('mic.stop', { ownsContext: this.ownsContext });
		this.generation++;
		if (this.frameId !== null) this.deps.cancelFrame(this.frameId);
		this.frameId = null;
		this.source?.disconnect();
		this.filter?.disconnect();
		this.analyser?.disconnect();
		for (const track of this.stream?.getTracks() ?? []) track.stop();
		if (this.ownsContext) void this.context?.close().catch(() => {});
		this.source = null;
		this.filter = null;
		this.analyser = null;
		this.stream = null;
		this.context = null;
		this.ownsContext = false;
		this.samples = null;
	}

	private readonly tick = (timeMs: number): void => {
		if (!this.analyser || !this.samples || !this.context) return;
		const hidden = this.deps.hidden?.() ?? false;
		if (!hidden && this.stream?.getTracks().some((track) => track.muted)) this.mutedSinceMs ??= timeMs;
		else this.mutedSinceMs = null;
		this.muted = this.mutedSinceMs !== null && timeMs - this.mutedSinceMs >= MUTED_MS;
		const { state } = this.context;
		if (hidden || state === undefined || state === 'running') this.asleepSinceMs = null;
		else this.asleepSinceMs ??= timeMs;
		this.asleep = this.asleepSinceMs !== null && timeMs - this.asleepSinceMs >= ASLEEP_MS;
		if (state !== undefined && state !== 'running' && timeMs - this.lastResumeMs >= RESUME_EVERY_MS) {
			this.lastResumeMs = timeMs;
			void this.context.resume?.().catch(() => {});
		}
		this.analyser.getFloatTimeDomainData(this.samples);
		let energy = 0;
		for (const sample of this.samples) energy += sample * sample;
		const level = Math.sqrt(energy / this.samples.length);
		const detection = detectPitch(this.samples, this.context.sampleRate, {
			...this.yin,
			buffer: this.scratch
		});
		if (detection) {
			const { midi, cents } = nearestNote(detection.frequency, this.a4);
			this.onReading({
				timeMs,
				frequency: detection.frequency,
				confidence: detection.confidence,
				midi,
				noteName: midiNoteName(midi),
				cents,
				level
			});
		} else {
			this.onReading({ timeMs, frequency: null, confidence: 0, midi: null, noteName: null, cents: null, level });
		}
		// The callback may have stopped the tracker.
		if (this.frameId !== null) this.frameId = this.deps.requestFrame(this.tick);
	};
}
