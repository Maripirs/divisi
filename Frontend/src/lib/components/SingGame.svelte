<script lang="ts">
	// The sing game: one singer's line slides under a fixed playhead while the
	// choir plays, the microphone draws their pitch over the notes, and each
	// note scores points as it passes. Scoring runs in `SingAlongController`,
	// drawing in `GameStage`; this holds the game around them. Needs only a
	// parsed piece and a player, so any page can host it: the piece page's
	// Sing mode (`embedded`) and the standalone test page.
	import { onDestroy, onMount, untrack, type Snippet } from 'svelte';
	import { MAX_TEMPO_BPM, MIN_TEMPO_BPM } from '$lib/audio/tempo';
	import { pinchZoom } from '$lib/actions/pinchZoom';
	import ScoreZoomControls from '$lib/components/score/ScoreZoomControls.svelte';
	import SingSettings from '$lib/components/SingSettings.svelte';
	import type { MixPart, ParsedMIDI } from '$lib/midi/types';
	import { m } from '$lib/paraglide/messages';
	import { CountInPlayer, countInBeats } from '$lib/practice/game/countIn';
	import { buildGamePart, partChoices, type GamePart } from '$lib/practice/game/gamePart';
	import {
		judge,
		leaning,
		loadBest,
		saveBest,
		totalsOf,
		type BestResult,
		type JudgedNote
	} from '$lib/practice/game/gameScore';
	import { barAt, fitLoop, LOOP_BARS, loopSpan, suggestLoop, type BarRange } from '$lib/practice/game/practiceLoop';
	import {
		resolveCalibration,
		saveSettings,
		singCalibration,
		storedSettings,
		STRICTNESS,
		type Settings,
		type SingSettingsPanel
	} from '$lib/practice/game/singSettings';
	import { adjustedTimingMs, trailOffsetMs, type SungMoment } from '$lib/practice/game/timing';
	import { nearestNote } from '$lib/audio/pitch/notes';
	import { midiNoteName } from '$lib/practice/micTracker';
	import { DEFAULT_PITCH_SESSION_SETTINGS, type PitchFrame } from '$lib/practice/pitchSession';
	import { watchAudioRoute } from '$lib/audio/routeWatch';
	import { HeldMic } from '$lib/practice/game/heldMic';
	import { GameStage, stageColors, VIBRATO_MS } from '$lib/practice/game/stage';
	import { micErrorKind, type PitchTrackerFactory } from '$lib/practice/pitchMode';
	import { estimateLatencyMs, SingAlongController, type SingAlongPlayer } from '$lib/practice/singAlong';
	import { resolvedTheme, VERDICT_INKS } from '$lib/theme';
	import type { NoteId } from 'notation-engine';

	/** What the game needs from a player, beyond what sing-along does.
	 * `MidiPlayer` fits as is. */
	interface GamePlayer extends SingAlongPlayer {
		seek(ms: number): void;
		setTempo(bpm: number): void;
		setPartVolume(part: MixPart, volume: number): void;
		previewNote(midi: number): void;
		click(accent: boolean): void;
		/** The last playback stopped because the headphones went away. */
		readonly headphonesLost?: boolean;
		/** Plays straight to the speakers, with no `<audio>` bridge: picks the
		 * Playhead default (`defaultPlayheadMs`). Missing means the bridge. */
		readonly directOutput?: boolean;
	}

	interface Props {
		pieceId: string;
		title: string;
		parsed: ParsedMIDI;
		player: GamePlayer;
		createTracker: PitchTrackerFactory;
		/** The tempo shown as 100%. */
		baseTempo: number;
		/** The tempo, when not `baseTempo`. The game follows a change. */
		tempo?: number;
		/** The mixer part (or its base voice) to sing. The game follows a
		 * change, keeping its place. */
		partId?: string | null;
		/** Where to start, whole notes: the bar it is in. */
		initialWholes?: number;
		/** Inside a page that has its own header, Practice Setup (part, tempo,
		 * mix) and mode dock: no title, part menu, tempo, mix or settings
		 * drawer of its own, and it fills its box instead of the screen. The
		 * host shows `settingsPanel` in its drawer instead. */
		embedded?: boolean;
		/** Whether the settings drawer is open: embedded, the host's, which
		 * the game opens to test the mic and closes to sing. */
		settingsOpen?: boolean;
		/** Set by the game: its settings, for the host's drawer. */
		settingsPanel?: SingSettingsPanel | null;
		/** The host's controls, first in the bottom bar (the piece page's
		 * mode switch). */
		dock?: Snippet;
		onBack?: () => void;
		/** Where the music font is, for a host that serves its own copy. */
		fontUrl?: string;
		/** Shown in place of the usual advice when the microphone is refused. */
		micHelp?: Snippet;
		/** Shown while listening, for a host that listens to something else. */
		listeningLabel?: string;
		/** Extra sections for the standalone settings drawer. */
		moreSettings?: Snippet;
	}

	let {
		pieceId,
		title,
		parsed,
		player,
		createTracker,
		baseTempo,
		tempo,
		partId = null,
		initialWholes = 0,
		embedded = false,
		settingsOpen = $bindable(false),
		settingsPanel = $bindable(null),
		dock,
		onBack,
		fontUrl,
		micHelp,
		listeningLabel,
		moreSettings
	}: Props = $props();

	// The page mounts a fresh game per piece, so these never change under it.
	const choices = untrack(() => partChoices(parsed));
	function choiceFor(id: string | null): string {
		return (
			(
				choices.find((c) => c.key === id || c.mixParts.includes(id as MixPart)) ??
				choices.find((c) => parsed.parts.some((p) => c.mixParts.includes(p.id) && p.base === id)) ??
				choices[0]
			)?.key ?? ''
		);
	}
	let choiceKey = $state(untrack(() => choiceFor(partId)));
	let choice = $derived(choices.find((c) => c.key === choiceKey));
	// A player keeps its route for life, and the page mounts a fresh game
	// per player.
	const directOutput = untrack(() => player.directOutput ?? false);
	let settings = $state.raw<Settings>(storedSettings(directOutput));
	let tempoBpm = $state(untrack(() => tempo ?? baseTempo));

	// The host's part and tempo, as they change (the piece page's drawer).
	$effect(() => {
		const key = choiceFor(partId);
		untrack(() => {
			if (key !== choiceKey) choosePart(key, true);
		});
	});
	$effect(() => {
		const next = tempo;
		untrack(() => {
			if (next !== undefined && next !== tempoBpm) setTempo(next);
		});
	});

	/** The bars going round, or null. */
	let loop = $state.raw<BarRange | null>(null);
	/** How each finished round went, 0 to 1. */
	let rounds = $state.raw<readonly number[]>([]);
	let barStarts = $state.raw<readonly number[]>([]);

	let part = $state.raw<GamePart | null>(null);
	let running = $state(false);
	/** The how-to line ("Follow the line…, use headphones") shows until the
	 * first run in this browser starts, then the strip is for news only. */
	const INTRO_SEEN_KEY = 'divisi:sing-intro-seen';
	let introSeen = $state(readIntroSeen());
	let mic = $state<'prompt' | 'requesting' | 'listening' | 'denied' | 'unavailable'>('prompt');
	let micOpen = $state(false);
	let beat = $state<{ left: number } | null>(null);
	let notes = $state.raw<ReadonlyMap<number, JudgedNote>>(new Map());
	let totals = $derived(totalsOf(notes));
	let looped = $derived(loop && part ? new Map([...notes].filter(([step]) => inLoop(step))) : notes);
	/** What the counters show: the loop's own notes while one is on. */
	let shown = $derived(loop ? totalsOf(looped) : totals);
	let anySung = $derived([...notes.values()].some((note) => note.grade !== 'skip' && note.hint !== 'silent'));
	let leans = $derived(leaning(notes));
	let suggestion = $derived(part ? suggestLoop(barStarts, part.steps, notes) : null);
	let progress = $state(0);
	let showResults = $state(false);
	let newBest = $state(false);
	let best = $state.raw<BestResult | null>(null);
	let ready = $state(false);
	let failed = $state(false);

	let stageEl: HTMLDivElement;
	let back: HTMLCanvasElement;
	let score: HTMLCanvasElement;
	let front: HTMLCanvasElement;

	let engine: typeof import('notation-engine') | undefined;
	let stage: GameStage | undefined;
	let stepOf = new Map<NoteId, number>();
	/** Where the playhead rests while nothing plays, whole notes. */
	let restWholes = $state(0);
	let runStart = 0;
	/** Whether the microphone picked up any pitch this run. */
	let heard = false;
	let silentRounds = 0;
	let destroyed = false;
	let frame = 0;
	let wakeLock: { release(): Promise<void> } | null = null;

	const heldMic = untrack(() => new HeldMic(createTracker, (open) => (micOpen = open), hearFrame, () => disconnected('mic')));
	const counted = untrack(
		() =>
			new CountInPlayer(
				player,
				() => {
					const { beats, beatWholes } = countInBeats({ beats: parsed.timeSignature.numerator, beatType: parsed.timeSignature.denominator });
					const counts = settings.countIn === 'always' || (settings.countIn === 'start' && runStart <= 1e-6);
					return { beats: counts ? beats : 0, beatMs: beatWholes * (part?.msPerWholeNote ?? 2000) * (player.baseBPM / player.tempoBPM) };
				},
				(index, beats) => {
					beat = { left: beats - index };
					player.click(index === 0);
					// The first note to sing, sounded under the count.
					if (index === 0) hear(firstStepFrom(runStart));
				}
			)
	);
	const controller = untrack(
		() =>
			new SingAlongController<NoteId>({
				player: counted,
				createTracker: heldMic.createTracker,
				// The playhead's hold-back is the measured output latency (the
				// reported one misses the `<audio>` bridge), so the trail and
				// the scoring line up with the playhead.
				estimateLatency: (sources) => {
					baseLatencyMs = estimateLatencyMs({ ...sources, outputMs: Math.max(0, -settings.playheadMs) });
					return Math.max(0, baseLatencyMs + settings.timingMs);
				},
				onReading: (reading) => {
					heard ||= reading.midi !== null;
					if (measuring && reading.midi !== null && sung.length < 30_000) sung.push({ wholes: reading.wholes, midi: reading.midi });
					stage?.addReading(reading, {
						toleranceCents: STRICTNESS[settings.strictness].toleranceCents,
						closeCents: STRICTNESS[settings.strictness].amberCents,
						vibratoWholes: (VIBRATO_MS * player.tempoBPM) / player.baseBPM / (part?.msPerWholeNote ?? 2000),
						anyOctave: settings.anyOctave
					});
				},
				onChange: (state) => {
					mic = state.mic;
					if (state.status === 'running') beat = null;
					collect(state.scores);
					const active = state.status === 'starting' || state.status === 'running';
					if (running && !active) ended(state.endReason);
					running = active;
					if (active && state.mic === 'listening') watchRoute();
				}
			})
	);

	$effect(() => {
		const colors = stageColors($resolvedTheme);
		if (ready) stage?.setColors(colors);
	});

	/** What the mic picks up, for the meter and the microphone test. */
	let meter = $state(0);
	let heardNote = $state<{ name: string; cents: number } | null>(null);
	let meterAt = 0;
	let loudest = 0;
	function hearFrame({ timeMs, frequency, confidence, level }: PitchFrame) {
		const voiced = frequency !== null && confidence >= DEFAULT_PITCH_SESSION_SETTINGS.minConfidence;
		// Fast up, slow down; a dB scale from about a whisper to full voice.
		const loud = level === undefined ? (voiced ? 0.7 : 0) : Math.min(1, Math.max(0, (20 * Math.log10(level + 1e-6) + 60) / 45));
		loudest = Math.max(loud, loudest * 0.94);
		if (running) listenFor(timeMs, voiced, level);
		if (timeMs - meterAt < 80) return;
		meterAt = timeMs;
		meter = Math.round(loudest * 20) / 20;
		if (!testing) return;
		const near = voiced ? nearestNote(frequency) : null;
		heardNote = near && { name: midiNoteName(near.midi), cents: Math.round(near.cents) };
	}

	/** Set when notes go by and no voice comes in: 'dead' when the mic gives
	 * no sound at all, not even a room's. */
	let unheard = $state<'quiet' | 'dead' | null>(null);
	const UNHEARD_MS = 4_000;
	const DEAD_LEVEL = 1e-5;
	let missing = { ms: 0, at: 0, level: 0 };
	function listenFor(timeMs: number, voiced: boolean, level = 1) {
		const passed = Math.min(100, Math.max(0, timeMs - missing.at));
		missing.at = timeMs;
		if (voiced) {
			missing = { ms: 0, at: timeMs, level: 0 };
			unheard = null;
			return;
		}
		if (!player.isPlaying || !part) return;
		const wholes = currentWholes();
		const due = part.steps.some((step) => step.midiPitches.length > 0 && wholes >= step.wholes && wholes < step.wholes + step.durationWholes);
		if (!due) return;
		missing.ms += passed;
		missing.level = Math.max(missing.level, level);
		if (missing.ms >= UNHEARD_MS) unheard = missing.level < DEAD_LEVEL ? 'dead' : 'quiet';
	}

	/** Headphones (or their mic) went away: pause at once, never carry on out
	 * loud. The next run opens whatever microphone is there then. */
	let cutOff = $state<'headphones' | 'mic' | null>(null);
	let stopWatching: (() => void) | null = null;
	function watchRoute() {
		stopWatching ??= watchAudioRoute({
			onLost: () => disconnected('headphones'),
			outputLatencyMs: () => (player.isPlaying ? (player.outputLatencyMs ?? null) : null)
		});
	}
	function stopWatch() {
		stopWatching?.();
		stopWatching = null;
	}
	function disconnected(what: 'headphones' | 'mic') {
		if (testing) void testMic(false);
		if (!running) return;
		// Before the pause: what was sung says nothing about the next route.
		cutOff = what;
		pause();
		heldMic.release();
	}

	/** The microphone test in Practice Setup. */
	let testing = $state(false);
	let tester: ReturnType<typeof createTracker> | null = null;
	async function testMic(on: boolean) {
		tester?.stop();
		tester = null;
		testing = on;
		heardNote = null;
		if (!on) return;
		pause();
		const mine = (tester = heldMic.createTracker());
		try {
			await mine.start(() => {});
		} catch (error) {
			if (tester !== mine) return;
			mic = micErrorKind(error);
			testing = false;
		}
	}
	// Settings change between runs: opening them (the host's drawer too)
	// pauses, and closing them ends a microphone test.
	$effect(() => {
		const open = settingsOpen;
		untrack(() => {
			if (open) {
				pause();
				showResults = false;
			} else if (testing) void testMic(false);
		});
	});

	/** Every pitch sung since the singer pressed start, all at one timing, to
	 * see whether the trail as a whole lies late. */
	let sung: SungMoment[] = [];
	/** False once the calibration changes mid-run: the run keeps the latency
	 * it started with, so the rest of it no longer measures the new one. */
	let measuring = true;
	/** The run's estimated latency, before the timing setting. */
	let baseLatencyMs = 0;
	/** The run being ended goes straight on (back two bars, start over). */
	let goingOn = false;
	/** The timing just changed by itself: what it was, for Undo. */
	let adjustedFrom = $state<number | null>(null);
	/** Undo means the singer knows better, for as long as the game is open. */
	let autoTiming = true;
	/** After a run: when the trail clearly lay late or early, the next run
	 * makes up for it. */
	function adjustTiming() {
		if (!autoTiming || !part) return;
		const lateMs = trailOffsetMs(sung, part.steps, part.msPerWholeNote * (player.baseBPM / player.tempoBPM), settings.anyOctave);
		sung = [];
		const timingMs = lateMs === null ? null : adjustedTimingMs(settings.timingMs, lateMs, baseLatencyMs);
		if (timingMs === null) return;
		adjustedFrom = settings.timingMs;
		setSettings({ timingMs });
	}
	function undoTiming() {
		if (adjustedFrom === null) return;
		autoTiming = false;
		setSettings({ timingMs: adjustedFrom });
		adjustedFrom = null;
	}
	// The Visual delay and the timing live in the Settings drawer's Advanced
	// section, which can change them (or reset them) while the game is open.
	// The playhead follows at once, even mid-run.
	onMount(() =>
		singCalibration.subscribe((calibration) => {
			const next = resolveCalibration(calibration, directOutput);
			if (next.timingMs !== settings.timingMs || next.playheadMs !== settings.playheadMs) {
				if (next.timingMs !== settings.timingMs) adjustedFrom = null;
				sung = [];
				measuring = false;
				settings = { ...settings, ...next };
			}
		})
	);

	let collected = 0;
	function collect(scores: (typeof controller)['state']['scores']) {
		if (scores.length === collected) return;
		if (scores.length > collected) {
			const next = new Map(notes);
			for (const one of scores.slice(collected)) {
				const step = stepOf.get(one.note.noteIds[0]);
				if (step === undefined) continue;
				const judged = judge(one);
				next.set(step, judged);
				stage?.setGrade(step, judged, gradeText(judged));
			}
			notes = next;
		}
		collected = scores.length;
	}

	function gradeText({ grade, hint }: JudgedNote): string | null {
		switch (grade) {
			case 'perfect':
				return m.sing_grade_perfect();
			case 'good':
				return m.sing_grade_good();
			case 'close':
				return hint === 'low' ? m.sing_hint_low() : m.sing_hint_high();
			case 'miss':
				return hint === 'low' ? m.sing_hint_too_low() : hint === 'high' ? m.sing_hint_too_high() : null;
			case 'skip':
				return null;
		}
	}

	function inLoop(step: number): boolean {
		if (!loop || !part) return true;
		const { from, to } = loopSpan(barStarts, loop);
		const at = part.steps[step].wholes;
		return at >= from - 1e-6 && at < to - 1e-6;
	}

	/** Loops these bars, or stops looping. */
	function setLoop(range: BarRange | null) {
		pause();
		if (!part || !stage) return;
		loop = range && fitLoop(barStarts, part.steps, range);
		rounds = [];
		silentRounds = 0;
		stage.setLoop(loop && loopSpan(barStarts, loop));
		// The run ends by itself after the last note it is given.
		controller.setSteps(loop ? part.steps.filter((_, step) => inLoop(step)) : part.steps, part.msPerWholeNote);
		if (loop) goTo(loopSpan(barStarts, loop).from);
	}

	function toggleLoop() {
		if (loop) return setLoop(null);
		const from = barAt(barStarts, currentWholes());
		setLoop({ from, to: from + LOOP_BARS - 1 });
	}

	function loopSuggestion() {
		if (!suggestion) return;
		showResults = false;
		setLoop(suggestion);
		void start();
	}

	const barNumbers = $derived(barStarts.map((_, bar) => part?.score.staves[0]?.measures[bar]?.number ?? String(bar + 1)));
	const barsLabel = (range: BarRange) =>
		range.from === range.to ? m.sing_bar({ bar: barNumbers[range.from] }) : m.sing_bars({ from: barNumbers[range.from], to: barNumbers[range.to] });

	// Read live by the settings panel, wherever the drawer is.
	settingsPanel = {
		get settings() {
			return settings;
		},
		get ready() {
			return ready && barStarts.length > 0;
		},
		get barNumbers() {
			return barNumbers;
		},
		get loop() {
			return loop;
		},
		get suggestion() {
			return suggestion;
		},
		get loopRange() {
			const from = barAt(barStarts, restWholes);
			return loop ?? suggestion ?? { from, to: from + LOOP_BARS - 1 };
		},
		barsLabel,
		setLoop,
		change(change: Partial<Settings>) {
			pause();
			setSettings(change);
		},
		get mic() {
			return mic;
		},
		get testing() {
			return testing;
		},
		get meter() {
			return meter;
		},
		get heardNote() {
			return heardNote;
		},
		testMic: (on: boolean) => void testMic(on)
	};

	onMount(() => {
		const observer = new ResizeObserver(() => stage?.resize(stageEl.clientWidth, stageEl.clientHeight));
		void (async () => {
			try {
				engine = await import('notation-engine');
				const made = await GameStage.create(engine, { back, score, front }, stageColors($resolvedTheme), fontUrl);
				if (destroyed) return;
				stage = made;
				stage.setZoom(settings.zoom);
				stage.resize(stageEl.clientWidth, stageEl.clientHeight);
				loadPart();
				goTo(stage.barStart(initialWholes));
				observer.observe(stageEl);
				ready = true;
				frame = requestAnimationFrame(tick);
			} catch (error) {
				console.error(error);
				failed = true;
			}
		})();
		return () => observer.disconnect();
	});

	onDestroy(() => {
		destroyed = true;
		stopWatch();
		cancelAnimationFrame(frame);
		controller.stop();
		tester?.stop();
		heldMic.release();
		void wakeLock?.release().catch(() => {});
	});

	function loadPart(keepPlace = false) {
		if (!engine || !stage || !choice) return;
		const place = restWholes;
		part = buildGamePart(engine, parsed, choice);
		stepOf = new Map(part.steps.map((step, i) => [step.noteIds[0], i]));
		stage.setPart(part);
		barStarts = stage.barStarts;
		sung = [];
		unheard = null;
		notes = new Map();
		setLoop(null);
		best = loadBest(pieceId, choice.key);
		applyVolumes();
		player.setTempo(tempoBpm);
		goTo(keepPlace ? stage.barStart(place) : 0);
	}

	function choosePart(key: string, keepPlace = false) {
		pause();
		choiceKey = key;
		showResults = false;
		loadPart(keepPlace);
	}

	/** Embedded, the host's mixer sets every part's volume. */
	function applyVolumes() {
		if (embedded) return;
		for (const one of parsed.parts) player.setPartVolume(one.id, choice?.mixParts.includes(one.id) ? settings.guide : settings.others);
	}

	function setSettings(change: Partial<Settings>) {
		settings = { ...settings, ...change };
		applyVolumes();
		saveSettings(settings, directOutput);
	}

	/** Zooming leaves a run going: only the notes' size changes. */
	function setZoom(zoom: number) {
		drag = null;
		setSettings({ zoom });
		stage?.setZoom(zoom);
	}

	function stepTempo(delta: number) {
		setTempo(Math.min(MAX_TEMPO_BPM, Math.max(MIN_TEMPO_BPM, tempoBpm + delta)));
	}

	function setTempo(bpm: number) {
		pause();
		tempoBpm = bpm;
		player.setTempo(tempoBpm);
		// The same delay is another distance on the score now.
		sung = [];
	}

	/** The moment under the playhead: what the singer hears right now. */
	function currentWholes(): number {
		const mpw = part?.msPerWholeNote ?? 0;
		if (!running || mpw <= 0) return restWholes;
		const rate = player.tempoBPM / player.baseBPM;
		if (!player.isPlaying) {
			// Counting in: roll up to the starting line.
			return counted.leadMs > 0 ? runStart - (counted.leadMs * rate) / mpw : restWholes;
		}
		// Held back by the Playhead setting (default -300 ms) rather than the
		// reported output latency: by eye, on a Mac's speakers, the sound
		// reached the singer about that long after the synth played it (the
		// `<audio>` bridge's buffering is not reported). Scoring keeps its
		// own latency allowance.
		return Math.max(runStart, (player.positionMs + settings.playheadMs * rate) / mpw);
	}

	function tick() {
		if (destroyed || !stage) return;
		const wholes = currentWholes();
		stage.draw(wholes, running);
		if (stage.endWholes > 0) {
			// Tenths of a percent are all the bar can show; rounding spares updates.
			const share = Math.round((Math.max(0, wholes) / stage.endWholes) * 1000) / 1000;
			if (share !== progress) progress = Math.min(1, share);
		}
		frame = requestAnimationFrame(tick);
	}

	function firstStepFrom(wholes: number): number {
		return part?.steps.findIndex((step) => step.wholes >= wholes - 1e-6) ?? -1;
	}

	function hear(step: number) {
		const midi = part?.heads[step]?.[0]?.midi;
		if (midi !== undefined) player.previewNote(midi);
	}

	/** Moves the playhead (stopping a run first). */
	function goTo(wholes: number) {
		pause();
		restWholes = Math.min(stage?.endWholes ?? 0, Math.max(0, wholes));
		player.seek(restWholes * (part?.msPerWholeNote ?? 0));
	}

	function readIntroSeen(): boolean {
		try {
			return localStorage.getItem(INTRO_SEEN_KEY) === '1';
		} catch {
			return false;
		}
	}

	/** `carryOn`: the singer never stopped (the next round of a loop, back two
	 * bars), so what they sang so far still counts for the timing. */
	async function start(carryOn = false) {
		if (running || !part || !stage) return;
		if (!carryOn) adjustedFrom = null;
		if (!carryOn || !measuring) sung = [];
		measuring = true;
		if (!introSeen) {
			introSeen = true;
			try {
				localStorage.setItem(INTRO_SEEN_KEY, '1');
			} catch {
				// Private browsing: it shows again next visit.
			}
		}
		if (testing) void testMic(false);
		showResults = false;
		settingsOpen = false;
		const span = loop ? loopSpan(barStarts, loop) : { from: 0, to: Infinity };
		const next = part.steps[firstStepFrom(restWholes)]?.wholes ?? Infinity;
		if (restWholes < span.from - 1e-6 || next >= span.to - 1e-6) restWholes = span.from;
		runStart = restWholes;
		player.seek(runStart * part.msPerWholeNote);
		// Singing a passage again replaces what was there.
		const kept = new Map(notes);
		for (const step of kept.keys()) if (part.steps[step].wholes >= runStart - 1e-6 && inLoop(step)) kept.delete(step);
		notes = kept;
		stage.clear(runStart, span.to);
		collected = 0;
		heard = false;
		unheard = null;
		missing = { ms: 0, at: 0, level: 0 };
		controller.setSettings({ ...STRICTNESS[settings.strictness], anyOctave: settings.anyOctave, vibratoMs: VIBRATO_MS });
		void keepAwake();
		cutOff = null;
		await controller.start();
	}

	function pause() {
		if (running) controller.stop();
	}

	function ended(reason: string | null) {
		beat = null;
		stopWatch();
		// The player noticed the headphones going before this page did.
		if (reason === 'paused' && player.headphonesLost) cutOff = 'headphones';
		// One silent round of a loop is listening; after two they have probably
		// put the phone down.
		const nextRound = reason === 'finished' && loop !== null && (heard || silentRounds === 0);
		// Not after a jump or a tempo change, which the trail was not sung to,
		// nor on the way out, where nobody would see it.
		if (!destroyed && !goingOn && !nextRound && !cutOff && (reason === 'finished' || reason === 'stopped' || reason === 'paused')) adjustTiming();
		// Held open, a silent microphone would stay silent: open it afresh next time.
		if (unheard === 'dead') heldMic.release();
		restWholes = Math.min(stage?.endWholes ?? 0, Math.max(runStart, player.positionMs / (part?.msPerWholeNote || 1)));
		void wakeLock?.release().catch(() => {});
		wakeLock = null;
		if (cutOff) heldMic.release();
		// However a run ends (the audio clock can jump when headphones are
		// unplugged), the music stops with it: the button says play again.
		player.pause();
		if (reason !== 'finished' || !part || !choice) return;
		if (loop) {
			rounds = [...rounds, shown.accuracy];
			goTo(loopSpan(barStarts, loop).from);
			silentRounds = heard ? 0 : silentRounds + 1;
			if (nextRound) queueMicrotask(() => void start(true));
			return;
		}
		// Only a whole sing-through counts as a result to beat.
		newBest = notes.size === part.steps.length && totals.judged > 0 && totals.points > (best?.points ?? 0);
		if (newBest) {
			best = { points: totals.points, accuracy: totals.accuracy };
			saveBest(pieceId, choice.key, best);
		}
		showResults = true;
	}

	/** Play and pause on the lock screen. Set once, in sight: on iOS, changing
	 * the metadata in the background has stopped background playback. */
	$effect(() => {
		if (!('mediaSession' in navigator)) return;
		const session = navigator.mediaSession;
		session.metadata = new MediaMetadata({ title });
		// Out of sight a phone will not open the microphone again.
		session.setActionHandler('play', () => {
			if (!document.hidden || micOpen) void start();
		});
		session.setActionHandler('pause', pause);
		return () => {
			session.metadata = null;
			session.setActionHandler('play', null);
			session.setActionHandler('pause', null);
		};
	});

	async function keepAwake() {
		try {
			wakeLock = (await (navigator as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen')) ?? null;
			if (!running) void wakeLock?.release();
		} catch {
			// Not supported or refused: the screen may dim.
		}
	}

	/** Moves the playhead without the singer stopping: no timing change, whose
	 * notice nobody would see. */
	function jumpTo(wholes: number) {
		goingOn = running;
		goTo(wholes);
		goingOn = false;
	}

	function restart() {
		const wasRunning = running;
		jumpTo(loop ? loopSpan(barStarts, loop).from : 0);
		void start(wasRunning);
	}

	/** Two bars before the current one, singing on if a run was going. */
	function backBars() {
		const wasRunning = running;
		const from = currentWholes();
		jumpTo(Math.max(stage?.barStart(from, 2) ?? 0, loop ? loopSpan(barStarts, loop).from : 0));
		if (wasRunning) void start(true);
	}

	let drag: { id: number; x: number; y: number; wholes: number; moved: boolean } | null = null;
	function pointerDown(event: PointerEvent) {
		if (event.button !== 0 || !ready) return;
		// A second finger is a pinch, not a drag.
		if (!event.isPrimary) {
			drag = null;
			return;
		}
		drag = { id: event.pointerId, x: event.clientX, y: event.clientY, wholes: currentWholes(), moved: false };
		stageEl.setPointerCapture(event.pointerId);
	}
	function pointerMove(event: PointerEvent) {
		if (!drag || drag.id !== event.pointerId || !stage) return;
		const dx = event.clientX - drag.x;
		if (!drag.moved && Math.abs(dx) < 8) return;
		if (!drag.moved) {
			drag.moved = true;
			drag.wholes = currentWholes();
		}
		goTo(stage.shifted(drag.wholes, -dx));
	}
	function pointerUp(event: PointerEvent) {
		if (!drag || drag.id !== event.pointerId) return;
		const tap = !drag.moved;
		drag = null;
		if (!tap || !stage || !part || running) return;
		const box = stageEl.getBoundingClientRect();
		const step = stage.stepAt(event.clientX - box.left, event.clientY - box.top);
		if (step === null) return;
		goTo(part.steps[step].wholes);
		hear(step);
	}

	function keydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			settingsOpen = false;
			showResults = false;
			return;
		}
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if ((event.target as HTMLElement).closest('input, select, textarea, button, a')) return;
		if (event.key === ' ') {
			event.preventDefault();
			if (running) pause();
			else void start();
		} else if (event.key === 'ArrowLeft') backBars();
	}

	function openSettings() {
		settingsOpen = true;
	}

	function openMicTest() {
		openSettings();
		void testMic(true);
	}

	let inks = $derived(VERDICT_INKS[$resolvedTheme]);

	/** Coloured ticks on the progress bar, one per judged note. */
	let loopBar = $derived.by(() => {
		const end = stage?.endWholes ?? 0;
		if (!loop || end <= 0) return null;
		const { from, to } = loopSpan(barStarts, loop);
		return { left: (from / end) * 100, width: ((Math.min(end, to) - from) / end) * 100 };
	});
	let marks = $derived.by(() => {
		if (!part || !ready) return [];
		const end = stage?.endWholes ?? 0;
		const steps = part.steps;
		return [...notes].flatMap(([step, { grade }]) => {
			if (grade === 'skip' || end <= 0) return [];
			return [{ step, grade, left: (steps[step].wholes / end) * 100, width: (steps[step].durationWholes / end) * 100 }];
		});
	});
	let percent = $derived(Math.round(shown.accuracy * 100));
	const asPercent = (share: number) => `${Math.round(share * 100)}%`;
	const RESULT_TITLES = [m.sing_result_title_0, m.sing_result_title_1, m.sing_result_title_2, m.sing_result_title_3];
</script>

{#snippet message()}
	{#if (mic === 'denied' || mic === 'unavailable') && micHelp}
		{@render micHelp()}
	{:else if mic === 'denied'}
		<p role="alert">{m.piece_pitch_mic_denied()}</p>
	{:else if mic === 'unavailable'}
		<p role="alert">{m.piece_pitch_mic_unavailable()}</p>
	{:else if mic === 'requesting'}
		<p>{m.piece_pitch_mic_requesting()}</p>
	{:else}
		<p>
			{#if micOpen}<i role="img" aria-label={m.sing_mic_on()} style:--level={meter}></i>{/if}
			{#if cutOff}
				<strong role="alert">{cutOff === 'headphones' ? m.sing_disconnected() : m.sing_mic_cut()}</strong>
			{:else if unheard}
				<strong role="alert">{unheard === 'dead' ? m.sing_mic_dead() : m.sing_mic_quiet()}</strong>
				{#if !running}<button type="button" class="text-link" onclick={openMicTest}>{m.sing_mic_test()}</button>{/if}
			{:else if !running && adjustedFrom !== null}
				{m.sing_timing_adjusted()}
				<button type="button" class="text-link" onclick={undoTiming}>{m.markup_undo()}</button>
			{:else if loop}
				{m.sing_looping({ bars: barsLabel(loop) })}
				{#if rounds.length > 0}<strong>{m.sing_round({ round: rounds.length, percent: asPercent(rounds[rounds.length - 1]) })}</strong>{/if}
			{:else if !running && suggestion}
				{m.sing_suggest({ bars: barsLabel(suggestion) })}
				<button type="button" class="text-link" onclick={loopSuggestion}>{m.sing_loop_them()}</button>
			{:else if micOpen}{listeningLabel ?? m.sing_mic_on()}
			{:else if totals.judged === 0 && !introSeen}{m.sing_intro()} {m.sing_headphones()}
			{:else if best}{m.sing_best({ points: best.points })}{/if}
		</p>
	{/if}
{/snippet}

<svelte:window onkeydown={keydown} />
<svelte:document
	onvisibilitychange={() => {
		// Minimized or locked, the music and the run go on; a microphone that
		// nobody is singing into does not.
		if (document.hidden) {
			if (!running) heldMic.release();
		} else if (running) void keepAwake();
	}}
/>

<div class="game" class:embedded style:--in-tune={inks.green} style:--close={inks.amber} style:--off={inks.red}>
	<header>
		{#if !embedded}
			{#if onBack}
				<button type="button" class="icon-btn back" onclick={onBack} aria-label={m.sing_back()}>
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
				</button>
			{/if}
			<h1>{title}</h1>
			<button type="button" class="icon-btn menu" onclick={openSettings} aria-label={m.piece_open_practice_setup()} aria-expanded={settingsOpen}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
			</button>
		{/if}
		<div class="strip">
			{#if embedded}
				<!-- The host's drawer picks the part and holds the settings, so
				     the strip has only the message and the counts. -->
				<div class="message">{@render message()}</div>
			{:else if choices.length > 0}
				<select aria-label={m.sing_part()} value={choiceKey} onchange={(e) => choosePart(e.currentTarget.value)}>
					{#each choices as one (one.key)}<option value={one.key}>{one.label}</option>{/each}
				</select>
			{/if}
			<dl>
				<div>
					<dt>{m.sing_in_tune()}</dt>
					<dd>{shown.judged > 0 ? `${percent}%` : '–'}</dd>
				</div>
				<div>
					<dt>{m.sing_streak()}</dt>
					<dd data-testid="sing-streak">{shown.streak}{#if shown.multiplier > 1}<b>×{shown.multiplier}</b>{/if}</dd>
				</div>
				<div>
					<dt>{m.sing_points()}</dt>
					<dd data-testid="sing-points">{shown.points}</dd>
				</div>
			</dl>
		</div>
	</header>

	<div class="stage-box">
	<!-- The keyboard does the same from the buttons below; the stage adds
	     dragging and tapping notes. -->
	<div
		class="stage"
		use:pinchZoom={{ zoom: settings.zoom, onZoom: setZoom }}
		bind:this={stageEl}
		role="img"
		aria-label={m.sing_stage()}
		data-testid="sing-stage"
		data-ready={ready}
		data-part={choice?.label}
		onpointerdown={pointerDown}
		onpointermove={pointerMove}
		onpointerup={pointerUp}
		onpointercancel={() => (drag = null)}
	>
		<canvas bind:this={back}></canvas>
		<canvas bind:this={score}></canvas>
		<canvas bind:this={front}></canvas>
		{#if beat}
			{#key beat.left}<div class="count" aria-live="assertive">{beat.left}</div>{/key}
		{/if}
		{#if choices.length === 0}
			<p class="notice">{m.sing_no_parts()}</p>
		{:else if failed}
			<p class="notice" role="alert">{m.piece_load_error()}</p>
		{:else if !ready}
			<p class="notice">{m.piece_loading_score()}</p>
		{/if}
	</div>
	{#if ready}
		<div class="zoom score-tokens"><ScoreZoomControls bind:zoom={() => settings.zoom, setZoom} /></div>
	{/if}
	</div>

	<footer>
		{#if dock}<div class="dock">{@render dock()}</div>{/if}
		{#if !embedded}<div class="message">{@render message()}</div>{/if}
		<div class="controls">
			<button type="button" class="icon-btn" disabled={!ready} onclick={restart} aria-label={m.sing_restart()} title={m.sing_restart()}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14M19 5L9 12l10 7z" /></svg>
			</button>
			<button type="button" class="icon-btn" disabled={!ready} onclick={backBars} aria-label={m.sing_back_bars()} title={m.sing_back_bars()}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5v5h5M4.6 10a8 8 0 1 1-.4 4" /></svg>
			</button>
			<button
				type="button"
				class="play-btn"
				disabled={!ready || choices.length === 0}
				onclick={() => (running ? pause() : void start())}
				aria-label={running ? m.sing_pause() : progress > 0 ? m.sing_resume() : m.sing_start()}
			>
				<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
					{#if running}<path d="M6 5h4v14H6zM14 5h4v14h-4z" />{:else}<path d="M8 5v14l11-7z" />{/if}
				</svg>
			</button>
			<div class="progress">
				<div class="track" aria-hidden="true">
					<div class="done" style:width="{progress * 100}%"></div>
					{#if loopBar}<div class="loop" style:left="{loopBar.left}%" style:width="{loopBar.width}%"></div>{/if}
					{#each marks as mark (mark.step)}
						<i class={mark.grade} style:left="{mark.left}%" style:width="{mark.width}%"></i>
					{/each}
				</div>
				<input
					type="range"
					min="0"
					max="1"
					step="0.001"
					aria-label={m.sing_position()}
					value={progress}
					disabled={!ready}
					oninput={(e) => goTo(Number(e.currentTarget.value) * (stage?.endWholes ?? 0))}
				/>
			</div>
			<button
				type="button"
				class="icon-btn"
				class:icon-btn--active={loop !== null}
				disabled={!ready || choices.length === 0}
				onclick={toggleLoop}
				aria-pressed={loop !== null}
				aria-label={m.sing_loop()}
				title={m.sing_loop()}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" /></svg>
			</button>
		</div>
	</footer>

	<!-- Embedded, the settings are a section of the host's Practice Setup
	     (`settingsPanel`), beside its tempo and mix. -->
	{#if settingsOpen && !embedded}
		<button type="button" class="backdrop" onclick={() => (settingsOpen = false)} aria-label={m.piece_close_practice_setup()}></button>
		<aside class="drawer" aria-label={m.piece_practice_setup()}>
			<div class="drawer-head">
				<h2>{m.piece_practice_setup()}</h2>
				<button type="button" class="icon-btn" onclick={() => (settingsOpen = false)} aria-label={m.piece_close_practice_setup()}>
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
				</button>
			</div>
			<section>
				<h3>{m.piece_tempo()}</h3>
				<div class="tempo-row">
					<button type="button" class="step-btn" disabled={tempoBpm <= MIN_TEMPO_BPM} aria-label={m.piece_decrease_tempo()} onclick={() => stepTempo(-1)}>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>
					</button>
					<span>{tempoBpm} BPM ({asPercent(tempoBpm / baseTempo)})</span>
					<button type="button" class="step-btn" disabled={tempoBpm >= MAX_TEMPO_BPM} aria-label={m.piece_increase_tempo()} onclick={() => stepTempo(1)}>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
					</button>
				</div>
				{#if tempoBpm !== baseTempo}
					<button type="button" class="text-link" onclick={() => stepTempo(baseTempo - tempoBpm)}>{m.piece_reset_to_default({ bpm: baseTempo })}</button>
				{/if}
			</section>
			<section>
				<h3>{m.piece_mix()}</h3>
				{#each [{ key: 'guide', label: m.sing_guide() }, { key: 'others', label: m.sing_others() }] as const as row (row.key)}
					<div class="balance-row">
						<label for="sing-{row.key}" class:active={row.key === 'guide'}>{row.label}</label>
						<input
							id="sing-{row.key}"
							type="range"
							min="0"
							max="1"
							step="0.05"
							value={settings[row.key]}
							oninput={(e) => setSettings({ [row.key]: Number(e.currentTarget.value) })}
						/>
						<output>{asPercent(settings[row.key])}</output>
					</div>
				{/each}
			</section>
			{#if settingsPanel}<SingSettings game={settingsPanel} />{/if}
			{@render moreSettings?.()}
		</aside>
	{/if}

	{#if showResults}
		<button type="button" class="backdrop" onclick={() => (showResults = false)} aria-label={m.sing_result_close()} tabindex="-1"></button>
		<section class="results" data-testid="sing-results" aria-label={RESULT_TITLES[totals.stars]()}>
			<div class="stars" role="img" aria-label={m.sing_result_stars({ stars: totals.stars })}>
				{#each [1, 2, 3] as star (star)}
					<svg viewBox="0 0 24 24" class:lit={totals.stars >= star} style:animation-delay="{star * 140}ms" aria-hidden="true">
						<path d="M12 2.5l2.9 6.2 6.8.8-5 4.6 1.3 6.7-6-3.4-6 3.4 1.3-6.7-5-4.6 6.8-.8z" />
					</svg>
				{/each}
			</div>
			<h2>{RESULT_TITLES[totals.stars]()}</h2>
			<p class="total">{totals.points}{#if newBest}<b>{m.sing_result_new_best()}</b>{/if}</p>
			<ul>
				<li class="perfect"><strong>{totals.counts.perfect}</strong>{m.sing_grade_perfect()}</li>
				<li class="good"><strong>{totals.counts.good}</strong>{m.sing_grade_good()}</li>
				<li class="close"><strong>{totals.counts.close}</strong>{m.sing_grade_close()}</li>
				<li class="miss"><strong>{totals.counts.miss}</strong>{m.sing_grade_miss()}</li>
			</ul>
			<p>{m.sing_result_streak({ count: totals.bestStreak })}</p>
			{#if leans}<p>{leans === 'low' ? m.sing_result_low() : m.sing_result_high()}</p>{/if}
			<div class="choices">
				{#if totals.stars === 0 && !anySung}
					<p>{m.sing_mic_quiet()}</p>
					<button type="button" class="btn btn-primary" onclick={openMicTest}>{m.sing_mic_test()}</button>
				{:else if adjustedFrom !== null}
					<p>
						{m.sing_timing_adjusted()}
						<button type="button" class="text-link" onclick={undoTiming}>{m.markup_undo()}</button>
					</p>
				{/if}
				{#if suggestion}
					<p>{m.sing_suggest({ bars: barsLabel(suggestion) })}</p>
					<button type="button" class="btn btn-primary" onclick={loopSuggestion}>{m.sing_result_loop({ bars: barsLabel(suggestion) })}</button>
				{/if}
				<button type="button" class="btn" class:btn-primary={!suggestion && anySung} onclick={restart}>{m.sing_result_again()}</button>
				<button type="button" class="btn" onclick={() => (showResults = false)}>{m.sing_result_close()}</button>
			</div>
		</section>
	{/if}
</div>

<style>
	/* The bars, buttons and drawer follow the piece page's (`piece/[id]`),
	   and every colour is an app token or a sing-along verdict ink. */
	.game {
		position: fixed;
		inset: 0;
		display: flex;
		flex-direction: column;
		background: var(--bg);
		color: var(--text);
		overflow: hidden;
		overscroll-behavior: none;
		/* Nothing here scrolls but the drawer and results: a drag on the bars
		   would otherwise move the page around the game. */
		touch-action: none;
	}

	/* Embedded in the piece page's Sing mode: that page's header is above, so
	   the game's own is one slim strip, and the page's mode switch (`dock`)
	   shares the bottom bar, laid out like the page's practice dock. */
	.game.embedded {
		position: absolute;
		z-index: 1;
	}

	.dock,
	.controls {
		display: contents;
	}

	header,
	footer {
		flex: none;
		background: var(--surface);
		z-index: 1;
	}

	header {
		display: grid;
		grid-template: 'back title menu' auto 'strip strip strip' auto / 36px minmax(0, 1fr) 36px;
		align-items: center;
		column-gap: 0.75rem;
		padding: calc(0.625rem + env(safe-area-inset-top, 0px)) calc(0.75rem + env(safe-area-inset-right, 0px)) 0
			calc(0.75rem + env(safe-area-inset-left, 0px));
		border-bottom: 1px solid var(--border);
	}

	.back {
		grid-area: back;
	}

	.menu {
		grid-area: menu;
	}

	h1 {
		grid-area: title;
		margin: 0;
		overflow: hidden;
		font-size: 1rem;
		font-weight: 800;
		line-height: 1.2;
		text-align: center;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.strip {
		grid-area: strip;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		width: 100%;
		max-width: 40rem;
		margin: 0 auto;
		padding: 0.5rem 0.25rem;
	}

	select {
		min-width: 0;
		min-height: 36px;
		padding: 0.4rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface);
		color: var(--text);
		font: inherit;
		font-size: 0.875rem;
		font-weight: 600;
	}

	/* The counts, inline: a small label beside each number. */
	dl {
		display: flex;
		flex: none;
		gap: 0.9rem;
		margin: 0;
	}

	dl > div {
		display: flex;
		align-items: baseline;
		gap: 0.3rem;
	}

	dt {
		font-size: 0.75rem;
		line-height: 1.2;
		color: var(--text-muted);
	}

	dd {
		margin: 0;
		min-width: 1.5ch;
		font-size: 1rem;
		font-weight: 800;
		line-height: 1.2;
		font-variant-numeric: tabular-nums;
	}

	dd b {
		margin-left: 0.25rem;
		padding: 0.05rem 0.35rem;
		border-radius: var(--radius-full);
		background: var(--accent);
		color: var(--accent-contrast);
		font-size: 0.75rem;
		vertical-align: 0.15em;
	}

	.stage-box {
		position: relative;
		flex: 1;
		min-height: 0;
	}

	.zoom {
		position: absolute;
		right: 0;
		bottom: 0;
	}

	.stage {
		position: relative;
		height: 100%;
		background: var(--surface);
		cursor: grab;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
	}

	.stage:active {
		cursor: grabbing;
	}

	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}

	.count {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		font-size: clamp(5rem, 28vh, 11rem);
		font-weight: 800;
		color: var(--accent);
		pointer-events: none;
		animation: count 0.6s ease-out both;
	}

	@keyframes count {
		from {
			opacity: 1;
			transform: scale(1.25);
		}
		to {
			opacity: 0.35;
			transform: scale(1);
		}
	}

	.notice {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		margin: 0;
		padding: 1rem;
		text-align: center;
		color: var(--text-muted);
	}

	footer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		padding: 0.6rem calc(1rem + env(safe-area-inset-right, 0px)) calc(0.75rem + env(safe-area-inset-bottom, 0px))
			calc(1rem + env(safe-area-inset-left, 0px));
		border-top: 1px solid var(--border);
	}

	.message {
		flex: 1 0 100%;
		display: grid;
		place-content: center;
		min-height: 2.25rem;
		font-size: 0.8125rem;
		line-height: 1.35;
		text-align: center;
		text-wrap: balance;
		color: var(--text-muted);
	}

	.message p {
		margin: 0;
	}

	.message strong {
		color: var(--text);
	}

	.message [role='alert'] {
		color: var(--danger);
	}

	/* The mic light swells with what it hears. */
	.message i {
		display: inline-block;
		width: 8px;
		height: 8px;
		margin-right: 0.6rem;
		border-radius: 50%;
		background: var(--off);
		box-shadow: 0 0 0 calc(var(--level, 0) * 6px) color-mix(in srgb, var(--off) 30%, transparent);
		transition: box-shadow 0.08s linear;
	}

	button {
		font: inherit;
		cursor: pointer;
	}

	button:focus-visible,
	select:focus-visible,
	input:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}

	.icon-btn {
		flex: none;
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		padding: 0;
		border: 0;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--text);
	}

	.icon-btn:hover:not(:disabled) {
		background: var(--surface-2);
	}

	.icon-btn--active,
	.icon-btn--active:hover:not(:disabled) {
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.icon-btn:disabled,
	.play-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.icon-btn svg {
		width: 21px;
		height: 21px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.play-btn {
		flex: none;
		display: grid;
		place-items: center;
		width: 52px;
		height: 52px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.play-btn:hover:not(:disabled) {
		background: var(--accent-hover);
	}

	.play-btn svg {
		width: 24px;
		height: 24px;
	}

	.progress {
		position: relative;
		flex: 1;
		min-width: 0;
		height: 32px;
		margin-left: 0.4rem;
	}

	.track {
		position: absolute;
		inset: 12px 0;
		border-radius: var(--radius-full);
		background: var(--surface-2);
		overflow: hidden;
	}

	.track i {
		position: absolute;
		top: 0;
		bottom: 0;
		min-width: 2px;
		background: var(--in-tune);
	}

	.track .close {
		background: var(--close);
	}

	.track .miss {
		background: var(--off);
	}

	.done {
		height: 100%;
		background: color-mix(in srgb, var(--accent) 45%, var(--surface-2));
	}

	/* The looped bars, bracketed on the bar. */
	.loop {
		position: absolute;
		inset-block: 0;
		border: 2px solid var(--accent);
		border-radius: 3px;
	}

	.progress input {
		position: absolute;
		inset: 0;
		height: 100%;
		margin: 0;
		background: transparent;
	}

	.progress input::-moz-range-track {
		background: transparent;
	}

	.backdrop {
		position: fixed;
		inset: 0;
		z-index: 2;
		border: 0;
		background: rgba(10, 10, 20, 0.35);
		cursor: default;
	}

	.drawer,
	.results {
		overscroll-behavior: contain;
		touch-action: pan-y;
	}

	.drawer {
		position: fixed;
		top: 0;
		right: 0;
		bottom: 0;
		z-index: 3;
		display: flex;
		flex-direction: column;
		gap: 1.25rem;
		width: min(360px, 100vw);
		padding: calc(1rem + env(safe-area-inset-top, 0px)) calc(1.25rem + env(safe-area-inset-right, 0px))
			calc(1.5rem + env(safe-area-inset-bottom, 0px)) 1.25rem;
		overflow-y: auto;
		border-left: 1px solid var(--border);
		background: var(--surface);
		box-shadow: var(--shadow);
		animation: slide-in 0.18s ease-out;
	}

	@keyframes slide-in {
		from {
			transform: translateX(100%);
		}
	}

	.drawer-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	h2 {
		margin: 0;
		font-size: 1.0625rem;
		font-weight: 800;
	}

	h3 {
		margin: 0 0 0.5rem;
		color: var(--text-muted);
		font-size: 0.8125rem;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	output {
		color: var(--text-muted);
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		text-align: right;
	}

	.text-link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font-size: 0.8125rem;
		font-weight: 650;
	}

	section > .text-link {
		display: block;
		margin-top: 0.5rem;
	}

	/* A finger-sized target around a small link. */
	.message .text-link {
		margin: -0.6rem -0.4rem;
		padding: 0.6rem 0.4rem;
	}

	.tempo-row {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 1rem;
	}

	.tempo-row span {
		min-width: 8rem;
		text-align: center;
		color: var(--text-muted);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}

	.step-btn {
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text);
	}

	.step-btn:hover:not(:disabled) {
		border-color: var(--accent);
		color: var(--accent);
	}

	.step-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.step-btn svg {
		width: 18px;
		height: 18px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
	}

	.balance-row {
		display: grid;
		grid-template-columns: 6rem minmax(0, 1fr) 3rem;
		align-items: center;
		gap: 0.6rem;
		padding: 0.4rem 0;
	}

	.balance-row label {
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--text-muted);
	}

	.balance-row .active {
		color: var(--accent);
	}

	.drawer input[type='range'] {
		display: block;
		margin: 0;
	}

	.results {
		position: fixed;
		top: 50%;
		left: 50%;
		z-index: 3;
		width: min(24rem, calc(100% - 2rem));
		max-height: calc(100% - 1rem);
		padding: 1.5rem;
		overflow-y: auto;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface);
		box-shadow: var(--shadow);
		text-align: center;
		transform: translate(-50%, -50%);
	}

	.results p {
		margin: 0;
		font-size: 0.875rem;
		color: var(--text-muted);
	}

	.stars svg {
		width: 2.75rem;
		fill: var(--surface-2);
	}

	.stars svg:nth-child(2) {
		width: 3.75rem;
	}

	.stars .lit {
		fill: var(--accent);
		animation: star 0.45s ease-out backwards;
	}

	@keyframes star {
		from {
			opacity: 0;
			transform: scale(0.3) rotate(-40deg);
		}
	}

	.results h2 {
		margin-top: 0.25rem;
		font-size: 1.375rem;
	}

	.results .total {
		font-size: 2.5rem;
		font-weight: 800;
		line-height: 1.2;
		font-variant-numeric: tabular-nums;
		color: var(--text);
	}

	.total b {
		display: block;
		font-size: 0.875rem;
		color: var(--accent);
	}

	ul {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		margin: 0.75rem 0;
		padding: 0;
		list-style: none;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	li strong {
		display: block;
		font-size: 1.375rem;
		color: var(--in-tune);
	}

	.close strong {
		color: var(--close);
	}

	.miss strong {
		color: var(--off);
	}

	.choices {
		display: grid;
		gap: 0.5rem;
		margin-top: 1rem;
	}

	/* As `.btn` in `shell.css`, which the player pages don't load. */
	.btn {
		min-height: 44px;
		padding: 0 0.9rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-full);
		background: var(--surface);
		color: var(--text);
		font-size: 0.875rem;
		font-weight: 700;
	}

	.btn:hover:where(:not(:disabled)) {
		border-color: var(--accent);
		background: var(--surface-2);
	}

	.btn-primary,
	.btn-primary:hover:where(:not(:disabled)) {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.embedded header {
		display: block;
		padding: 0 calc(0.75rem + env(safe-area-inset-right, 0px)) 0 calc(0.75rem + env(safe-area-inset-left, 0px));
	}

	/* One slim row: the message, then the counts. `wrap-reverse` drops a
	   message too long to share the row under the counts, not above. */
	.embedded .strip {
		flex-wrap: wrap-reverse;
		justify-content: flex-start;
		gap: 0.15rem 0.75rem;
		max-width: none;
		min-height: 2.25rem;
		padding: 0.3rem 0;
	}

	.embedded dl {
		margin-left: auto;
	}

	.embedded .strip .message {
		flex: 1 1 auto;
		min-width: 0;
		min-height: 0;
		place-content: center start;
		text-align: left;
		text-wrap: pretty;
	}

	.embedded footer {
		flex-wrap: wrap;
		gap: 0.5rem 0.75rem;
		padding: 0.5rem calc(0.75rem + env(safe-area-inset-right, 0px)) calc(0.5rem + env(safe-area-inset-bottom, 0px))
			calc(0.75rem + env(safe-area-inset-left, 0px));
	}

	.embedded .controls {
		flex: 1 1 0;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	@media (max-width: 599px) {
		.embedded .controls {
			order: 3;
			flex-basis: 100%;
		}
	}

	/* Wide screens keep it to the one row, cutting a long message short. */
	@media (min-width: 600px) {
		.embedded .strip .message {
			flex-basis: 0;
		}
		.embedded .strip .message p {
			overflow: hidden;
			white-space: nowrap;
			text-overflow: ellipsis;
		}
	}

	/* A phone on its side: every pixel of height goes to the score. */
	@media (orientation: landscape) and (max-height: 500px) {
		header {
			grid-template: 'back title strip menu' auto / 36px minmax(0, 1fr) auto 36px;
			padding-top: calc(0.15rem + env(safe-area-inset-top, 0px));
			padding-bottom: 0.15rem;
		}
		h1 {
			font-size: 0.9rem;
			text-align: left;
		}
		.strip {
			padding: 0;
		}
		select {
			min-height: 32px;
			padding-block: 0.1rem;
		}
		footer {
			flex-wrap: nowrap;
			padding-top: 0.2rem;
			padding-bottom: calc(0.2rem + env(safe-area-inset-bottom, 0px));
		}
		.message {
			order: 1;
			flex: 0 1 auto;
			max-width: 45%;
			min-height: 0;
			margin-left: 0.5rem;
			font-size: 0.75rem;
		}
		.play-btn {
			width: 40px;
			height: 40px;
		}
		.results {
			width: min(34rem, calc(100% - 2rem));
			padding: 0.75rem 1rem;
		}
		.choices {
			display: flex;
			flex-wrap: wrap;
			justify-content: center;
			margin-top: 0.6rem;
		}
		.choices p {
			flex: 1 0 100%;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.count,
		.drawer,
		.stars .lit {
			animation: none;
		}
	}
</style>
