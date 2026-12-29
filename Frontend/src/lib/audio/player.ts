import { watchAudioRoute } from './routeWatch';
import { wakeContext } from './wakeContext';
import { MAX_TEMPO_BPM, MIN_TEMPO_BPM } from './tempo';
import { get } from 'svelte/store';
import { buildPlaybackMidi } from '../midi/playbackMidiBuilder.ts';
import { audioDiagnostics, resolveDirectOutput } from './audioDiagnostics.ts';
import { probe } from './probeLog.ts';
import { MIX_PARTS, VOICE_PARTS, type MixPart, type ParsedMIDI } from '../midi/types.ts';

const TICKS_PER_BEAT = 480; // must match `playbackMidiBuilder.ts`'s constant

// js-synthesizer ships as a plain UMD script (not an ES module — its WASM
// glue code isn't bundler-friendly, per the library's own README), loaded
// via <script> tags into `window.JSSynth` rather than `import`ed. `any` is
// deliberate here: this file is the vendor-integration boundary, not the
// portable algorithm core (that's `midi/`) — see the Android-portability
// reasoning carried over from the iOS app's plan.
//
// `AudioWorkletNodeSynthesizer` (not the plain `Synthesizer`) is the class
// actually used below — it runs FluidSynth's render loop on the dedicated
// audio-rendering thread via an AudioWorklet, rather than on the main
// thread via a `ScriptProcessorNode`. That matters because main-thread work
// (e.g. a full score relayout on a display-mode change) can stall a
// `ScriptProcessorNode`'s callback long enough to be audible; an
// AudioWorkletNode's `process()` runs regardless of main-thread load. See
// the backlog note this closed in `plan.md`.
declare global {
	interface Window {
		JSSynth: {
			waitForReady(): Promise<void>;
			AudioWorkletNodeSynthesizer: new () => JSSynthesizer;
			// Nested under `Constants` in the vendored bundle's export map
			// (`Constants: () => Constants_namespaceObject`, which holds
			// `PlayerSetTempoType`) — not a top-level `JSSynth` export.
			Constants: { PlayerSetTempoType: { Internal: 0; ExternalBpm: 1; ExternalMidi: 2 } };
		};
	}
}

interface JSSynthesizer {
	init(sampleRate: number): void;
	// No frame-count/buffer-size argument here (unlike the plain
	// `Synthesizer`'s `createAudioNode`) — the AudioWorklet's render
	// quantum is fixed by the browser, not something this library lets
	// callers tune.
	createAudioNode(context: AudioContext): AudioNode;
	loadSFont(bin: ArrayBuffer): Promise<number>;
	resetPlayer(): Promise<void>;
	addSMFDataToPlayer(bin: ArrayBuffer): Promise<void>;
	playPlayer(): Promise<void>;
	stopPlayer(): void;
	seekPlayer(ticks: number): void;
	midiControl(chan: number, ctrl: number, val: number): void;
	midiNoteOn(chan: number, key: number, vel: number): void;
	midiNoteOff(chan: number, key: number): void;
	midiProgramChange(chan: number, prognum: number): void;
	setPlayerTempo(tempoType: number, tempo: number): void;
	close(): void;
}

// Tap-to-hear (`previewNote`) gets its own channel so its volume never
// depends on the mixer: playback uses channels 0..N-1, one per mixer bucket
// (`playbackMidiBuilder.ts`'s `channelForPart`), and a choir piece never
// gets anywhere near 16 of those. 15 rather than "the next free one" so it
// also stays clear of 9, which General MIDI reserves for drums.
const PREVIEW_CHANNEL = 15;
// General MIDI's drum channel and its woodblock keys, for count-in clicks.
const DRUM_CHANNEL = 9;
const CLICK_ACCENT_KEY = 76;
const CLICK_KEY = 77;
const PREVIEW_DURATION_MS = 600;
const PREVIEW_VELOCITY = 100;
// How long after the preview's note-off to keep the `<audio>` element
// running, so FluidSynth's release tail isn't cut off mid-decay.
const PREVIEW_RELEASE_TAIL_MS = 400;
// How long `unlock()` keeps the `<audio>` element running while waiting for
// the `play()` it was unlocked for (a mic permission prompt can take a while).
const UNLOCK_GRACE_MS = 15_000;

export { MIN_TEMPO_BPM, MAX_TEMPO_BPM };

// Loaded onto the main thread as `window.JSSynth` — needed there for the
// `AudioWorkletNodeSynthesizer` constructor and `Constants`, even though
// the actual synthesis work happens on the worklet thread below.
const VENDOR_SCRIPTS = ['/vendor/libfluidsynth-2.4.6.js', '/vendor/js-synthesizer.js'];
// Registered into the AudioWorklet's own global scope via
// `audioWorklet.addModule()` (a separate JS environment from the main
// thread's `window` — the two `libfluidsynth-2.4.6.js` loads are not
// redundant). `js-synthesizer.worklet.js` self-registers the processor
// (`registerAudioWorkletProcessor()`) as soon as the module loads.
const WORKLET_MODULES = ['/vendor/libfluidsynth-2.4.6.js', '/vendor/js-synthesizer.worklet.js'];
const SOUNDFONT_URL = '/soundfonts/TimGM6mb.sf2';

let vendorScriptsLoaded: Promise<void> | null = null;

// Dev-only probe log (`./probeLog.ts`): a per-player id and how many players
// are alive, to catch a second player running alongside the first.
let nextProbeId = 1;
let livePlayers = 0;

function loadVendorScript(src: string): Promise<void> {
	const existing = document.querySelector<HTMLScriptElement>(`script[data-divisi-vendor-src="${src}"]`);
	if (existing?.dataset.loaded === 'true') return Promise.resolve();
	if (existing?.dataset.loading === 'true') {
		return new Promise<void>((resolve, reject) => {
			existing.addEventListener('load', () => resolve(), { once: true });
			existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
		});
	}

	return new Promise<void>((resolve, reject) => {
		const script = document.createElement('script');
		script.src = src;
		script.async = false;
		script.dataset.divisiVendorSrc = src;
		script.dataset.loading = 'true';
		script.onload = () => {
			delete script.dataset.loading;
			script.dataset.loaded = 'true';
			resolve();
		};
		script.onerror = () => {
			script.remove();
			reject(new Error(`Failed to load ${src}`));
		};
		document.head.appendChild(script);
	});
}

function loadVendorScripts(): Promise<void> {
	if (vendorScriptsLoaded) return vendorScriptsLoaded;
	vendorScriptsLoaded = (async () => {
		for (const src of VENDOR_SCRIPTS) {
			await loadVendorScript(src);
		}
		await window.JSSynth.waitForReady();
	})().catch((error) => {
		vendorScriptsLoaded = null;
		throw error;
	});
	return vendorScriptsLoaded;
}

/**
 * Plays a `ParsedMIDI` accurately and lets its four SATB parts be balanced
 * live, using a WASM FluidSynth instance (via js-synthesizer's
 * `AudioWorkletNodeSynthesizer`, rendering on the audio thread rather than
 * the main thread) as the sound engine and the page's own `AudioContext`
 * clock as the single source of truth for playback position — never a
 * polled readout.
 *
 * The whole piece is fed to one FluidSynth player instance (accurate,
 * sample-scheduled by the synth itself) rather than driving individual
 * note events ourselves; live per-part volume is a MIDI CC7 (channel
 * volume) message sent to that part's channel — see
 * `playbackMidiBuilder.ts` for why the channel numbers are ones this
 * player assigns itself rather than whatever the source file used.
 */
export class MidiPlayer {
	private readonly context: AudioContext;
	private readonly synth: JSSynthesizer;
	// The synth's output is routed here rather than straight to
	// `context.destination`, then re-played through a real `<audio>` element
	// below — plain Web Audio API output gets suspended by iOS Safari the
	// moment the tab is backgrounded or the phone locks, since iOS only
	// grants continued background execution to genuine `HTMLMediaElement`
	// playback (the Media Session API's lock-screen controls need that same
	// real element to attach to; they don't grant background execution by
	// themselves).
	//
	// Both are `null` with direct output (Settings > Advanced > Audio
	// route, see `./audioDiagnostics.ts`), where the synth node goes
	// straight to `context.destination` and no bridge exists; every use
	// below is null-safe for that. Background/lock-screen playback is
	// expected not to survive in direct mode. Desktops default to direct,
	// since there the bridge plays off pitch once Sing mode opens the mic
	// and nobody needs lock-screen audio; phones and tablets keep the
	// bridge unless the singer picks otherwise.
	private readonly streamDestination: MediaStreamAudioDestinationNode | null;
	private readonly audioEl: HTMLAudioElement | null;
	private channelForPart: Record<MixPart, number> | null = null;
	private durationMs = 0;
	private pausedAtMs = 0;
	private startContextTime = 0;
	private playing = false;
	/** A `play()` still waiting for the audio to wake up. Whoever clears it
	 * (`pause()` above all) calls that start off. */
	private starting: { done: Promise<void> } | null = null;
	private stopWatchingRoute: (() => void) | null = null;
	private lostRoute = false;
	// The tempo `msToTick` was built against — ticks in the loaded SMF are
	// spaced for this tempo (see `playbackMidiBuilder.ts`), so it never
	// changes after `load()` even while `currentTempoBPM` does live.
	private baseTempoBPM = 120;
	// The live playback tempo (`setTempo`) — starts equal to `baseTempoBPM`
	// and diverges only once the human moves the tempo control.
	private currentTempoBPM = 120;
	private destroyed = false;
	private readonly probeId = nextProbeId++;
	// The keys `previewChord` currently has sounding (empty if none), and the
	// timers that end them and later re-pause the `<audio>` element. Kept
	// separate: `play()` cancels only the re-pause (so it can't pause real
	// playback that just started), never the note-off (which would leave a
	// stuck note).
	private previewKeys: number[] = [];
	private previewNoteOffTimeout: ReturnType<typeof setTimeout> | undefined;
	private previewPauseTimeout: ReturnType<typeof setTimeout> | undefined;

	private constructor(
		context: AudioContext,
		synth: JSSynthesizer,
		streamDestination: MediaStreamAudioDestinationNode | null,
		audioEl: HTMLAudioElement | null
	) {
		this.context = context;
		this.synth = synth;
		this.streamDestination = streamDestination;
		this.audioEl = audioEl;
		// Paused from outside the page (a call, unplugged headphones): the
		// music must not run on unheard, or come back out loud by itself.
		// `pause()` and a quick `play()` leave a late event behind, hence the
		// look at how the element stands now.
		audioEl?.addEventListener('pause', () => {
			if (this.playing && audioEl.paused) this.pause();
		});
	}

	/** True when the synth plays straight to `context.destination`, with no
	 * `<audio>` bridge (and so none of its extra output delay). */
	get directOutput(): boolean {
		return this.audioEl === null;
	}

	/** True when the last playback stopped because the headphones went away. */
	get headphonesLost(): boolean {
		return this.lostRoute;
	}

	private watchRoute(): void {
		this.stopWatchingRoute?.();
		this.stopWatchingRoute = watchAudioRoute({
			outputLatencyMs: () => this.outputLatencyMs,
			onLost: () => {
				if (!this.playing) return;
				this.pause();
				this.lostRoute = true;
			}
		});
	}

	private unwatchRoute(): void {
		this.stopWatchingRoute?.();
		this.stopWatchingRoute = null;
	}

	static async create(): Promise<MidiPlayer> {
		await loadVendorScripts();
		// The Advanced audio options (`./audioDiagnostics.ts`): read once
		// here, so a change applies to the next player created, never to a
		// live one.
		const diagnostics = get(audioDiagnostics);
		const directOutput = resolveDirectOutput(diagnostics);
		const context = diagnostics.latencyPlayback ? new AudioContext({ latencyHint: 'playback' }) : new AudioContext();
		// Must happen before constructing the node below — these register
		// the processor into this context's own AudioWorklet global scope,
		// a separate environment per `AudioContext`.
		for (const url of WORKLET_MODULES) {
			await context.audioWorklet.addModule(url);
		}
		const synth = new window.JSSynth.AudioWorkletNodeSynthesizer();
		synth.init(context.sampleRate);
		const node = synth.createAudioNode(context);

		let streamDestination: MediaStreamAudioDestinationNode | null = null;
		let audioEl: HTMLAudioElement | null = null;
		if (directOutput) {
			// Direct output: no bridge at all, one buffering stage fewer, and
			// the desktop default. See the
			// `streamDestination` field comment for what that costs
			// (background audio).
			node.connect(context.destination);
		} else {
			streamDestination = context.createMediaStreamDestination();
			node.connect(streamDestination);

			// Not attached to the visible DOM tree (no layout/paint role, audio
			// only) but still appended to `document.body`, which some browsers
			// require for the background-audio/lock-screen allowances above to
			// actually apply.
			audioEl = document.createElement('audio');
			audioEl.style.display = 'none';
			audioEl.setAttribute('playsinline', ''); // iOS Safari: never take over fullscreen
			audioEl.srcObject = streamDestination.stream;
			document.body.appendChild(audioEl);
		}

		// One line per player so a Web Inspector session on the phone shows
		// which audio options are live.
		// `outputLatency` is missing on some Safari versions (logs
		// `undefined`), and both latencies can still read 0 until the
		// context has actually started running.
		console.info('[divisi audio]', {
			latencyHint: diagnostics.latencyPlayback ? 'playback' : 'interactive (default)',
			routing: directOutput ? 'direct (context.destination)' : 'bridge (<audio> element)',
			routingChosen: diagnostics.directOutput === null ? 'device default' : 'explicit',
			sampleRate: context.sampleRate,
			baseLatency: context.baseLatency,
			outputLatency: context.outputLatency
		});

		const soundfont = await fetch(SOUNDFONT_URL).then((r) => r.arrayBuffer());
		await synth.loadSFont(soundfont);

		const player = new MidiPlayer(context, synth, streamDestination, audioEl);
		probe('player.create', { id: player.probeId, live: ++livePlayers, sampleRate: context.sampleRate });
		return player;
	}

	/** Loads a new piece, replacing whatever was previously loaded and
	 * resetting playback to the start. */
	async load(parsed: ParsedMIDI): Promise<void> {
		if (this.destroyed) return;
		this.stop();
		const { bytes, channelForPart } = buildPlaybackMidi(parsed);
		if (this.destroyed) return;
		this.channelForPart = channelForPart;
		this.baseTempoBPM = parsed.tempoBPM;
		this.currentTempoBPM = parsed.tempoBPM;
		this.durationMs = Math.max(
			0,
			...parsed.notes.map((n) => n.startMs + n.durationMs),
			...parsed.backingNotes.map((n) => n.startMs + n.durationMs),
			0
		);
		this.pausedAtMs = 0;
		await this.synth.resetPlayer();
		if (this.destroyed) return;
		await this.synth.addSMFDataToPlayer(bytes.buffer as ArrayBuffer);
		if (this.destroyed) return;
		// Set after `resetPlayer`/`addSMFDataToPlayer`, which (re)initialize
		// the underlying fluid_player_t and would otherwise clobber this back
		// to the SMF's own tempo events.
		this.synth.setPlayerTempo(window.JSSynth.Constants.PlayerSetTempoType.ExternalBpm, this.currentTempoBPM);
		probe('player.load', { id: this.probeId, durationMs: this.durationMs, tempoBPM: this.currentTempoBPM });
	}

	/** Resolves once playing, or without playing when paused meanwhile or when
	 * the phone will not give the audio back. A
	 * second call while starting waits for the same start. */
	async play(): Promise<void> {
		if (this.destroyed) return;
		if (this.playing) return;
		if (this.starting) return this.starting.done;
		probe('player.play', { id: this.probeId, atMs: this.pausedAtMs, contextState: this.context.state });
		const start = { done: Promise.resolve() };
		this.starting = start;
		start.done = this.startPlaying(start).finally(() => {
			if (this.starting === start) this.starting = null;
		});
		return start.done;
	}

	private async startPlaying(start: object): Promise<void> {
		this.cancelPreviewPause();
		// Both fired before any other await, so the `<audio>` element's
		// play() call still originates from the same user gesture that
		// invoked this method — iOS Safari's autoplay gate requires that,
		// not just that a gesture happened *somewhere* earlier in the chain.
		const resumeAudioEl = this.audioEl ? this.audioEl.play().catch(() => {}) : Promise.resolve();
		const [awake] = await Promise.all([wakeContext(this.context), resumeAudioEl]);
		if (this.starting !== start) return;
		if (!awake) {
			probe('player.wakeFailed', { id: this.probeId, contextState: this.context.state });
			this.audioEl?.pause();
			return;
		}
		this.synth.seekPlayer(this.msToTick(this.pausedAtMs));
		await this.synth.playPlayer();
		if (this.starting !== start) {
			// Called off after the synth had started. A newer start, or music
			// already playing again, is left alone.
			if (!this.starting && !this.playing && !this.destroyed) this.synth.stopPlayer();
			return;
		}
		this.startContextTime = this.context.currentTime - this.pausedAtMs / 1000 / this.rate;
		this.playing = true;
		this.lostRoute = false;
		this.watchRoute();
		probe('player.started', { id: this.probeId, contextTime: this.context.currentTime });
	}

	pause(): void {
		if (this.destroyed) return;
		probe('player.pause', { id: this.probeId, atMs: Math.round(this.positionMs), wasPlaying: this.playing });
		if (this.starting) {
			this.starting = null;
			this.audioEl?.pause();
		}
		if (!this.playing) return;
		this.unwatchRoute();
		this.pausedAtMs = this.positionMs;
		this.synth.stopPlayer();
		this.audioEl?.pause();
		this.playing = false;
	}

	private stop(): void {
		if (this.destroyed) return;
		this.starting = null;
		this.unwatchRoute();
		this.synth.stopPlayer();
		this.audioEl?.pause();
		this.playing = false;
		this.pausedAtMs = 0;
	}

	destroy(): void {
		if (this.destroyed) return;
		probe('player.destroy', { id: this.probeId, live: --livePlayers });
		this.starting = null;
		this.unwatchRoute();
		this.endPreviewNote();
		this.cancelPreviewPause();
		this.synth.stopPlayer();
		this.playing = false;
		this.pausedAtMs = 0;
		this.channelForPart = null;
		this.destroyed = true;
		if (this.audioEl) {
			this.audioEl.pause();
			this.audioEl.srcObject = null;
			this.audioEl.remove();
		}
		this.synth.close();
		void this.context.close().catch(() => {});
	}

	/** Sounds one note briefly (~0.6s), for tap-to-hear on the score. Sent
	 * straight to the synth as a live note on `PREVIEW_CHANNEL`, outside the
	 * loaded SMF player, at a fixed channel volume set right here, so a
	 * voice part the singer muted in the mixer is still audible when tapped.
	 * A one-note `previewChord`; see there for the gesture and overlap
	 * rules. */
	previewNote(midiPitch: number): void {
		this.previewChord([{ midiPitch, volume: 1 }]);
	}

	/** Sounds several notes at once, each at its own `volume` (0 to 1, as
	 * note velocity: the preview channel's volume is shared by every key on
	 * it), for `durationMs`. Step mode sounds a step this way, the part being
	 * practised at full volume and the other parts quieter. Out-of-range
	 * pitches and silent notes are dropped.
	 *
	 * Like `play()`, resumes the `<audio>` element and `AudioContext`
	 * synchronously, before anything else, so the call still counts as
	 * inside the tap's user gesture for iOS Safari's autoplay gate. Neither
	 * is awaited: the note-ons can be queued immediately and simply start
	 * sounding once the context is running.
	 *
	 * A second call before the first chord ends cuts the first one off
	 * before starting the new one, so rapid taps never pile up or leave a
	 * stuck note. */
	previewChord(notes: readonly { midiPitch: number; volume: number }[], durationMs = PREVIEW_DURATION_MS): void {
		if (this.destroyed) return;
		const keys = new Map<number, number>();
		for (const { midiPitch, volume } of notes) {
			const key = Math.round(midiPitch);
			if (!Number.isFinite(key) || key < 0 || key > 127) continue;
			const velocity = Math.round(Math.min(1, Math.max(0, volume)) * PREVIEW_VELOCITY);
			// One key once: the loudest request wins.
			if (velocity > 0 && velocity > (keys.get(key) ?? 0)) keys.set(key, velocity);
		}
		if (keys.size === 0) return;
		probe('player.preview', { id: this.probeId, keys: [...keys.keys()] });
		if (this.audioEl?.paused) void this.audioEl.play().catch(() => {});
		if (this.context.state !== 'running') void this.context.resume().catch(() => {});
		this.endPreviewNote();
		this.cancelPreviewPause();
		this.synth.midiControl(PREVIEW_CHANNEL, 7, 127);
		for (const [key, velocity] of keys) this.synth.midiNoteOn(PREVIEW_CHANNEL, key, velocity);
		this.previewKeys = [...keys.keys()];
		this.previewNoteOffTimeout = setTimeout(() => {
			this.previewNoteOffTimeout = undefined;
			this.endPreviewNote();
			// Leaves the `<audio>` element as it found it (paused, if playback
			// isn't running) once the release has rung out, so a lone preview
			// doesn't leave the page looking like it's playing media.
			this.previewPauseTimeout = setTimeout(() => {
				this.previewPauseTimeout = undefined;
				if (!this.destroyed && !this.playing) this.audioEl?.pause();
			}, PREVIEW_RELEASE_TAIL_MS);
		}, durationMs);
	}

	/** One count-in click. Assumes audio is already unlocked (see `unlock`). */
	click(accent: boolean): void {
		if (this.destroyed) return;
		const key = accent ? CLICK_ACCENT_KEY : CLICK_KEY;
		this.synth.midiControl(DRUM_CHANNEL, 7, 110);
		this.synth.midiNoteOn(DRUM_CHANNEL, key, accent ? 115 : 85);
		this.synth.midiNoteOff(DRUM_CHANNEL, key);
	}

	/** Resumes the `<audio>` element and `AudioContext` synchronously, without
	 * starting playback, for a caller that must await something else (the mic
	 * permission prompt) between the tap and `play()`: the output is unlocked
	 * inside the tap's user gesture, as iOS Safari requires. If `play()` never
	 * follows, the element is paused again after `UNLOCK_GRACE_MS`. */
	unlock(): void {
		if (this.destroyed || this.playing) return;
		if (this.audioEl?.paused) void this.audioEl.play().catch(() => {});
		if (this.context.state !== 'running') void this.context.resume().catch(() => {});
		this.cancelPreviewPause();
		this.previewPauseTimeout = setTimeout(() => {
			this.previewPauseTimeout = undefined;
			if (!this.destroyed && !this.playing && this.previewKeys.length === 0) this.audioEl?.pause();
		}, UNLOCK_GRACE_MS);
	}

	/** Releases whichever preview notes are sounding, if any. */
	private endPreviewNote(): void {
		if (this.previewNoteOffTimeout !== undefined) {
			clearTimeout(this.previewNoteOffTimeout);
			this.previewNoteOffTimeout = undefined;
		}
		for (const key of this.previewKeys) this.synth.midiNoteOff(PREVIEW_CHANNEL, key);
		this.previewKeys = [];
	}

	private cancelPreviewPause(): void {
		if (this.previewPauseTimeout === undefined) return;
		clearTimeout(this.previewPauseTimeout);
		this.previewPauseTimeout = undefined;
	}

	seek(ms: number): void {
		if (this.destroyed) return;
		const clamped = Math.min(this.durationMs, Math.max(0, ms));
		this.pausedAtMs = clamped;
		probe('player.seek', { id: this.probeId, ms: Math.round(clamped), playing: this.playing });
		this.synth.seekPlayer(this.msToTick(clamped));
		if (this.playing) {
			this.startContextTime = this.context.currentTime - clamped / 1000 / this.rate;
		}
	}

	/** Live playback tempo, in BPM — re-anchors the position clock so musical
	 * position stays continuous across the change instead of jumping (see
	 * `positionMs`'s doc comment for why a rate multiplier is needed at all). */
	setTempo(bpm: number): void {
		if (this.destroyed) return;
		const clamped = Math.round(Math.min(MAX_TEMPO_BPM, Math.max(MIN_TEMPO_BPM, bpm)));
		if (clamped === this.currentTempoBPM) return;
		probe('player.tempo', { id: this.probeId, bpm: clamped });
		if (this.playing) {
			const positionAtOldRate = this.positionMs;
			this.currentTempoBPM = clamped;
			this.pausedAtMs = positionAtOldRate;
			this.startContextTime = this.context.currentTime - positionAtOldRate / 1000 / this.rate;
		} else {
			this.currentTempoBPM = clamped;
		}
		this.synth.setPlayerTempo(window.JSSynth.Constants.PlayerSetTempoType.ExternalBpm, clamped);
	}

	get tempoBPM(): number {
		return this.currentTempoBPM;
	}

	get baseBPM(): number {
		return this.baseTempoBPM;
	}

	/** `currentTempoBPM / baseTempoBPM` — how much faster/slower than the
	 * piece's original tempo playback is currently running. */
	private get rate(): number {
		return this.currentTempoBPM / this.baseTempoBPM;
	}

	/** Live per-bucket volume, `0`–`1` — sent as a MIDI CC7 (channel volume)
	 * message to that bucket's channel, no restart needed. */
	setPartVolume(part: MixPart, volume: number): void {
		if (this.destroyed) return;
		if (!this.channelForPart) return;
		const channel = this.channelForPart[part];
		const midiValue = Math.round(Math.min(1, Math.max(0, volume)) * 127);
		probe('player.volume', { id: this.probeId, part, volume: midiValue });
		this.synth.midiControl(channel, 7, midiValue);
	}

	get isPlaying(): boolean {
		return this.playing;
	}

	/** Current playback position, in ms of *musical* time at the piece's
	 * original tempo — the same unit `durationMs`/`msPerWholeNote` (in
	 * `musicXmlConverter.ts`) already use, so score/cursor code never needs
	 * to know playback is running faster or slower than that. Read directly
	 * off the `AudioContext` clock while playing — never a polled value —
	 * scaled by `rate` so a live tempo change (which speeds up/slows down
	 * *real* elapsed time per unit of musical time) still reports the right
	 * musical position. */
	get positionMs(): number {
		if (!this.playing) return this.pausedAtMs;
		const elapsed = (this.context.currentTime - this.startContextTime) * 1000 * this.rate;
		return Math.min(this.durationMs, Math.max(0, elapsed));
	}

	get duration(): number {
		return this.durationMs;
	}

	/** How long after `positionMs` the sound reaches the speaker, in ms, as
	 * the `AudioContext` reports it (`baseLatency + outputLatency`), or null
	 * when it reports neither (`outputLatency` is missing on some Safari
	 * versions, and both can read 0 until the context runs). The `<audio>`
	 * bridge adds its own buffering on top, which no API reports. */
	get outputLatencyMs(): number | null {
		const parts = [this.context.baseLatency, this.context.outputLatency].filter(
			(value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
		);
		return parts.length > 0 ? parts.reduce((sum, value) => sum + value, 0) * 1000 : null;
	}

	private msToTick(ms: number): number {
		// `ms` is musical time at the original tempo (see `positionMs`'s doc
		// comment), which is exactly what the built MIDI's ticks are spaced
		// for (`TICKS_PER_BEAT` — see `playbackMidiBuilder.ts`) — so this
		// always uses `baseTempoBPM`, never the live `currentTempoBPM`.
		return Math.round((ms / 1000) * (this.baseTempoBPM / 60) * TICKS_PER_BEAT);
	}
}

export { MIX_PARTS, VOICE_PARTS };
