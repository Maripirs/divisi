<script lang="ts">
	// The sing game: one singer's line slides under a fixed playhead while the
	// choir plays, the microphone draws their pitch over the notes, and each
	// note scores points as it passes. Scoring runs in `SingAlongController`,
	// drawing in `GameStage`; this holds the game around them. Needs only a
	// parsed piece and a player, so any page can host it.
	import { onDestroy, onMount, untrack, type Snippet } from 'svelte';
	import type { MixPart, ParsedMIDI } from '$lib/midi/types';
	import { m } from '$lib/paraglide/messages';
	import { CountInPlayer, countInBeats } from '$lib/practice/game/countIn';
	import { buildGamePart, partChoices, type GamePart } from '$lib/practice/game/gamePart';
	import {
		judge,
		loadBest,
		saveBest,
		totalsOf,
		type BestResult,
		type Grade,
		type JudgedNote
	} from '$lib/practice/game/gameScore';
	import { HeldMic } from '$lib/practice/game/heldMic';
	import { GameStage, STAGE_COLORS } from '$lib/practice/game/stage';
	import type { PitchTrackerFactory } from '$lib/practice/pitchMode';
	import { DEFAULT_OUTPUT_LATENCY_MS, estimateLatencyMs, SingAlongController, type SingAlongPlayer } from '$lib/practice/singAlong';
	import type { NoteId } from 'notation-engine';

	/** What the game needs from a player, beyond what sing-along does.
	 * `MidiPlayer` fits as is. */
	interface GamePlayer extends SingAlongPlayer {
		seek(ms: number): void;
		setTempo(bpm: number): void;
		setPartVolume(part: MixPart, volume: number): void;
		previewNote(midi: number): void;
		click(accent: boolean): void;
	}

	interface Props {
		pieceId: string;
		title: string;
		parsed: ParsedMIDI;
		player: GamePlayer;
		createTracker: PitchTrackerFactory;
		/** The tempo shown as 100%. */
		baseTempo: number;
		/** The mixer part (or its base voice) to start on. */
		initialPart?: string | null;
		onBack?: () => void;
		/** Where the music font is, for a host that serves its own copy. */
		fontUrl?: string;
		/** Shown in place of the usual advice when the microphone is refused. */
		micHelp?: Snippet;
		/** Shown while listening, for a host that listens to something else. */
		listeningLabel?: string;
	}

	let { pieceId, title, parsed, player, createTracker, baseTempo, initialPart = null, onBack, fontUrl, micHelp, listeningLabel }: Props = $props();

	const SETTINGS_KEY = 'divisi:sing-settings';
	const STRICTNESS = {
		easy: { toleranceCents: 50, amberCents: 80 },
		normal: { toleranceCents: 35, amberCents: 60 },
		hard: { toleranceCents: 20, amberCents: 40 }
	} as const;
	type Strictness = keyof typeof STRICTNESS;

	interface Settings {
		guide: number;
		others: number;
		strictness: Strictness;
		anyOctave: boolean;
		/** Extra delay on top of the estimated latency, ms. */
		timingMs: number;
	}
	const DEFAULTS: Settings = { guide: 0, others: 0.6, strictness: 'normal', anyOctave: true, timingMs: 0 };

	function storedSettings(): Settings {
		try {
			const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') ?? {};
			const number = (value: unknown, low: number, high: number, fallback: number) =>
				typeof value === 'number' && value >= low && value <= high ? value : fallback;
			return {
				guide: number(stored.guide, 0, 1, DEFAULTS.guide),
				others: number(stored.others, 0, 1, DEFAULTS.others),
				strictness: stored.strictness in STRICTNESS ? stored.strictness : DEFAULTS.strictness,
				anyOctave: typeof stored.anyOctave === 'boolean' ? stored.anyOctave : DEFAULTS.anyOctave,
				timingMs: number(stored.timingMs, -200, 400, DEFAULTS.timingMs)
			};
		} catch {
			return DEFAULTS;
		}
	}

	// The page mounts a fresh game per piece, so these never change under it.
	const choices = untrack(() => partChoices(parsed));
	let choiceKey = $state(
		untrack(
			() =>
				(
					choices.find((c) => c.key === initialPart || c.mixParts.includes(initialPart as MixPart)) ??
					choices.find((c) => parsed.parts.some((p) => c.mixParts.includes(p.id) && p.base === initialPart)) ??
					choices[0]
				)?.key ?? ''
		)
	);
	let choice = $derived(choices.find((c) => c.key === choiceKey));
	let settings = $state.raw<Settings>(storedSettings());
	let speed = $state(100);

	let running = $state(false);
	let mic = $state<'prompt' | 'requesting' | 'listening' | 'denied' | 'unavailable'>('prompt');
	let micOpen = $state(false);
	let beat = $state<{ left: number } | null>(null);
	let notes = $state.raw<ReadonlyMap<number, JudgedNote>>(new Map());
	let totals = $derived(totalsOf(notes));
	let progress = $state(0);
	let settingsOpen = $state(false);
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
	let part = $state.raw<GamePart | null>(null);
	let stepOf = new Map<NoteId, number>();
	/** Where the playhead rests while nothing plays, whole notes. */
	let restWholes = 0;
	let runStart = 0;
	let destroyed = false;
	let frame = 0;
	let wakeLock: { release(): Promise<void> } | null = null;

	const heldMic = untrack(() => new HeldMic(createTracker, (open) => (micOpen = open)));
	const counted = untrack(
		() =>
			new CountInPlayer(
				player,
				() => {
					const { beats, beatWholes } = countInBeats({ beats: parsed.timeSignature.numerator, beatType: parsed.timeSignature.denominator });
					return { beats, beatMs: beatWholes * (part?.msPerWholeNote ?? 2000) * (player.baseBPM / player.tempoBPM) };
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
				estimateLatency: (sources) => Math.max(0, estimateLatencyMs(sources) + settings.timingMs),
				onReading: (reading) =>
					stage?.addReading(reading, {
						toleranceCents: STRICTNESS[settings.strictness].toleranceCents,
						closeCents: STRICTNESS[settings.strictness].amberCents,
						anyOctave: settings.anyOctave
					}),
				onChange: (state) => {
					mic = state.mic;
					if (state.status === 'running') beat = null;
					collect(state.scores);
					const active = state.status === 'starting' || state.status === 'running';
					if (running && !active) ended(state.endReason);
					running = active;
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

	onMount(() => {
		const observer = new ResizeObserver(() => stage?.resize(stageEl.clientWidth, stageEl.clientHeight));
		void (async () => {
			try {
				engine = await import('notation-engine');
				const made = await GameStage.create(engine, { back, score, front }, fontUrl);
				if (destroyed) return;
				stage = made;
				stage.resize(stageEl.clientWidth, stageEl.clientHeight);
				loadPart();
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
		cancelAnimationFrame(frame);
		controller.stop();
		heldMic.release();
		void wakeLock?.release().catch(() => {});
	});

	function loadPart() {
		if (!engine || !stage || !choice) return;
		part = buildGamePart(engine, parsed, choice);
		stepOf = new Map(part.steps.map((step, i) => [step.noteIds[0], i]));
		stage.setPart(part);
		controller.setSteps(part.steps, part.msPerWholeNote);
		notes = new Map();
		best = loadBest(pieceId, choice.key);
		applyVolumes();
		goTo(0);
	}

	function choosePart(key: string) {
		pause();
		choiceKey = key;
		showResults = false;
		loadPart();
	}

	function applyVolumes() {
		for (const one of parsed.parts) player.setPartVolume(one.id, choice?.mixParts.includes(one.id) ? settings.guide : settings.others);
	}

	function setSettings(change: Partial<Settings>) {
		settings = { ...settings, ...change };
		applyVolumes();
		try {
			localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
		} catch {
			// Private browsing: settings last for this visit.
		}
	}

	function setSpeed(value: number) {
		pause();
		speed = value;
		player.setTempo(Math.round((baseTempo * value) / 100));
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
		return Math.max(runStart, (player.positionMs - (player.outputLatencyMs ?? DEFAULT_OUTPUT_LATENCY_MS) * rate) / mpw);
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

	async function start() {
		if (running || !part || !stage) return;
		showResults = false;
		settingsOpen = false;
		if (firstStepFrom(restWholes) < 0) restWholes = 0;
		runStart = restWholes;
		player.seek(runStart * part.msPerWholeNote);
		// Singing a passage again replaces what was there.
		const kept = new Map(notes);
		for (const step of kept.keys()) if (part.steps[step].wholes >= runStart - 1e-6) kept.delete(step);
		notes = kept;
		stage.clear(runStart);
		collected = 0;
		controller.setSettings({ ...STRICTNESS[settings.strictness], anyOctave: settings.anyOctave });
		void keepAwake();
		await controller.start();
	}

	function pause() {
		if (running) controller.stop();
	}

	function ended(reason: string | null) {
		beat = null;
		restWholes = Math.min(stage?.endWholes ?? 0, Math.max(runStart, player.positionMs / (part?.msPerWholeNote || 1)));
		void wakeLock?.release().catch(() => {});
		wakeLock = null;
		if (reason !== 'finished' || !part || !choice) return;
		player.pause();
		// Only a whole sing-through counts as a result to beat.
		newBest = notes.size === part.steps.length && totals.judged > 0 && totals.points > (best?.points ?? 0);
		if (newBest) {
			best = { points: totals.points, accuracy: totals.accuracy };
			saveBest(pieceId, choice.key, best);
		}
		showResults = true;
	}

	async function keepAwake() {
		try {
			wakeLock = (await (navigator as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen')) ?? null;
			if (!running) void wakeLock?.release();
		} catch {
			// Not supported or refused: the screen may dim.
		}
	}

	function restart() {
		goTo(0);
		void start();
	}

	/** Two bars before the current one, singing on if a run was going. */
	function backBars() {
		const wasRunning = running;
		const from = currentWholes();
		goTo(stage?.barStart(from, 2) ?? 0);
		if (wasRunning) void start();
	}

	function goToFirstMiss() {
		const miss = [...notes].filter(([, note]) => note.grade === 'miss').map(([step]) => step);
		if (!part || miss.length === 0) return;
		showResults = false;
		goTo(stage?.barStart(part.steps[Math.min(...miss)].wholes, 1) ?? 0);
	}

	let drag: { id: number; x: number; y: number; wholes: number; moved: boolean } | null = null;
	function pointerDown(event: PointerEvent) {
		if (event.button !== 0 || !ready) return;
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
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if ((event.target as HTMLElement).closest('input, select, textarea, button, a')) return;
		if (event.key === ' ') {
			event.preventDefault();
			if (running) pause();
			else void start();
		} else if (event.key === 'ArrowLeft') backBars();
	}

	/** Coloured ticks on the progress bar, one per judged note. */
	let marks = $derived.by(() => {
		if (!part || !ready) return [];
		const end = stage?.endWholes ?? 0;
		const colors: Partial<Record<Grade, string>> = {
			perfect: STAGE_COLORS.inTune,
			good: STAGE_COLORS.inTune,
			close: STAGE_COLORS.close,
			miss: STAGE_COLORS.off
		};
		const steps = part.steps;
		return [...notes].flatMap(([step, { grade }]) => {
			const color = colors[grade];
			if (!color || end <= 0) return [];
			return [{ step, color, left: (steps[step].wholes / end) * 100, width: (steps[step].durationWholes / end) * 100 }];
		});
	});
	let percent = $derived(Math.round(totals.accuracy * 100));
	const RESULT_TITLES = [m.sing_result_title_0, m.sing_result_title_1, m.sing_result_title_2, m.sing_result_title_3];
</script>

<svelte:window onkeydown={keydown} />
<svelte:document
	onvisibilitychange={() => {
		if (document.hidden) {
			pause();
			heldMic.release();
		}
	}}
/>

<div class="game" style:--in-tune={STAGE_COLORS.inTune} style:--close={STAGE_COLORS.close} style:--off={STAGE_COLORS.off}>
	<header>
		{#if onBack}
			<button type="button" class="icon" onclick={onBack} aria-label={m.sing_back()}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
			</button>
		{/if}
		<div class="piece">
			<h1>{title}</h1>
			{#if choices.length > 0}
				<select aria-label={m.sing_part()} value={choiceKey} onchange={(e) => choosePart(e.currentTarget.value)}>
					{#each choices as one (one.key)}<option value={one.key}>{one.label}</option>{/each}
				</select>
			{/if}
		</div>
		<dl>
			<div class="streak" class:hot={totals.multiplier > 1}>
				<dt>{m.sing_streak()}</dt>
				<dd data-testid="sing-streak">{totals.streak}{#if totals.multiplier > 1}<b>×{totals.multiplier}</b>{/if}</dd>
			</div>
			<div>
				<dt>{m.sing_points()}</dt>
				<dd data-testid="sing-points">{totals.points}</dd>
			</div>
		</dl>
	</header>

	<!-- The keyboard does the same from the buttons below; the stage adds
	     dragging and tapping notes. -->
	<div
		class="stage"
		bind:this={stageEl}
		role="img"
		aria-label={m.sing_stage()}
		data-testid="sing-stage"
		data-ready={ready}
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

	<div class="progress">
		<div class="track" aria-hidden="true">
			<div class="done" style:width="{progress * 100}%"></div>
			{#each marks as mark (mark.step)}
				<i style:left="{mark.left}%" style:width="{mark.width}%" style:background={mark.color}></i>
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

	<footer>
		<div class="message">
			{#if (mic === 'denied' || mic === 'unavailable') && micHelp}
				{@render micHelp()}
			{:else if mic === 'denied'}
				<p role="alert">{m.piece_pitch_mic_denied()}</p>
			{:else if mic === 'unavailable'}
				<p role="alert">{m.piece_pitch_mic_unavailable()}</p>
			{:else if mic === 'requesting'}
				<p>{m.piece_pitch_mic_requesting()}</p>
			{:else if totals.judged > 0}
				<p class="tuned"><strong>{percent}%</strong> {m.sing_in_tune()}</p>
			{:else if !running}
				<p>{m.sing_intro()} {m.sing_headphones()}</p>
			{/if}
			{#if micOpen}<p class="live"><i></i>{listeningLabel ?? m.sing_mic_on()}</p>
			{:else if best}<p class="best">{m.sing_best({ points: best.points })}</p>{/if}
		</div>
		<div class="controls">
			<button type="button" class="icon" disabled={!ready} onclick={restart} aria-label={m.sing_restart()} title={m.sing_restart()}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14M19 5L9 12l10 7z" /></svg>
			</button>
			<button type="button" class="icon" disabled={!ready} onclick={backBars} aria-label={m.sing_back_bars()} title={m.sing_back_bars()}>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5v5h5M4.6 10a8 8 0 1 1-.4 4" /></svg>
			</button>
			<button type="button" class="go" disabled={!ready || choices.length === 0} onclick={() => (running ? pause() : void start())}>
				{running ? m.sing_pause() : progress > 0 ? m.sing_resume() : m.sing_start()}
			</button>
			<button
				type="button"
				class="icon"
				aria-label={m.sing_settings()}
				title={m.sing_settings()}
				aria-expanded={settingsOpen}
				onclick={() => (settingsOpen = !settingsOpen)}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></svg>
			</button>
		</div>
	</footer>

	{#if settingsOpen}
		<section class="sheet" aria-label={m.sing_settings()}>
			<label>
				<span>{m.sing_tempo()} <output>{speed}%</output></span>
				<input type="range" min="50" max="120" step="5" value={speed} onchange={(e) => setSpeed(Number(e.currentTarget.value))} />
			</label>
			<fieldset>
				<legend>{m.sing_strictness()}</legend>
				{#each [['easy', m.sing_strict_easy()], ['normal', m.sing_strict_normal()], ['hard', m.sing_strict_hard()]] as [value, label] (value)}
					<label>
						<input
							type="radio"
							name="strictness"
							{value}
							checked={settings.strictness === value}
							onchange={() => {
								pause();
								setSettings({ strictness: value as Strictness });
							}}
						/>{label}
					</label>
				{/each}
			</fieldset>
			<label>
				<span>{m.sing_guide()} <output>{Math.round(settings.guide * 100)}%</output></span>
				<input type="range" min="0" max="1" step="0.05" value={settings.guide} oninput={(e) => setSettings({ guide: Number(e.currentTarget.value) })} />
			</label>
			<label>
				<span>{m.sing_others()} <output>{Math.round(settings.others * 100)}%</output></span>
				<input type="range" min="0" max="1" step="0.05" value={settings.others} oninput={(e) => setSettings({ others: Number(e.currentTarget.value) })} />
			</label>
			<label>
				<span>{m.sing_timing()} <output>{m.sing_ms({ ms: settings.timingMs })}</output></span>
				<input
					type="range"
					min="-200"
					max="400"
					step="10"
					value={settings.timingMs}
					onchange={(e) => {
						pause();
						setSettings({ timingMs: Number(e.currentTarget.value) });
					}}
				/>
				<small>{m.sing_timing_hint()}</small>
			</label>
			<label class="check">
				<input
					type="checkbox"
					checked={settings.anyOctave}
					onchange={(e) => {
						pause();
						setSettings({ anyOctave: e.currentTarget.checked });
					}}
				/>{m.sing_any_octave()}
			</label>
			<small>{m.sing_drag_hint()}</small>
			<button type="button" class="go" onclick={() => (settingsOpen = false)}>{m.sing_settings_done()}</button>
		</section>
	{/if}

	{#if showResults}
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
				<li class="near"><strong>{totals.counts.close}</strong>{m.sing_grade_close()}</li>
				<li class="miss"><strong>{totals.counts.miss}</strong>{m.sing_grade_miss()}</li>
			</ul>
			<p>{m.sing_result_streak({ count: totals.bestStreak })}</p>
			<div class="choices">
				<button type="button" class="go" onclick={restart}>{m.sing_result_again()}</button>
				{#if totals.counts.miss > 0}
					<button type="button" class="plain" onclick={goToFirstMiss}>{m.sing_result_first_miss()}</button>
				{/if}
				<button type="button" class="plain" onclick={() => (showResults = false)}>{m.sing_result_close()}</button>
			</div>
		</section>
	{/if}
</div>

<style>
	/* The game keeps its own night stage in every app theme: the trail's
	   colours have to glow. Matches `STAGE_COLORS` in `stage.ts`. */
	.game {
		--ink: #f3efe4;
		--soft: #bdb2e6;
		--paper: #1d1147;
		--panel: #2d1d70;
		color-scheme: dark;
		position: fixed;
		inset: 0;
		display: flex;
		flex-direction: column;
		padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
		background: var(--panel);
		color: var(--ink);
		overflow: hidden;
	}

	header,
	footer {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.6rem 1rem;
	}

	.piece {
		flex: 1;
		min-width: 0;
	}

	h1 {
		margin: 0;
		font-size: 1rem;
		line-height: 1.3;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	select {
		max-width: 100%;
		padding: 0.1rem 0;
		border: 0;
		background: transparent;
		color: var(--soft);
		font: inherit;
		font-size: 0.875rem;
	}

	select option {
		background: var(--panel);
		color: var(--ink);
	}

	dl {
		display: flex;
		gap: 1.25rem;
		margin: 0;
		text-align: right;
	}

	dt {
		font-size: 0.75rem;
		color: var(--soft);
	}

	dd {
		margin: 0;
		min-width: 2.5ch;
		font-size: 1.5rem;
		font-weight: 800;
		line-height: 1.1;
		font-variant-numeric: tabular-nums;
	}

	dd b {
		margin-left: 0.3rem;
		font-size: 1rem;
		color: var(--close);
	}

	.stage {
		position: relative;
		flex: 1;
		min-height: 0;
		background: var(--paper);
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
		pointer-events: none;
		animation: count 0.6s ease-out both;
	}

	@keyframes count {
		from {
			opacity: 1;
			transform: scale(1.25);
		}
		to {
			opacity: 0.25;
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
	}

	.progress {
		position: relative;
		height: 28px;
		margin: 0 1rem;
	}

	.track {
		position: absolute;
		inset: 10px 0;
		border-radius: 4px;
		background: rgba(243, 239, 228, 0.16);
		overflow: hidden;
	}

	.track i {
		position: absolute;
		top: 0;
		bottom: 0;
		min-width: 2px;
	}

	.done {
		height: 100%;
		background: rgba(243, 239, 228, 0.35);
	}

	.progress input {
		position: absolute;
		inset: 0;
		height: 100%;
		margin: 0;
		background: transparent;
	}

	.progress input::-webkit-slider-thumb {
		background: var(--ink);
		border-color: var(--panel);
	}

	.progress input::-moz-range-track {
		background: transparent;
	}

	.progress input::-moz-range-thumb {
		background: var(--ink);
		border-color: var(--panel);
	}

	footer {
		justify-content: space-between;
	}

	.message {
		flex: 1;
		min-width: 0;
		font-size: 0.875rem;
		line-height: 1.35;
		color: var(--soft);
	}

	.message p {
		margin: 0;
	}

	.message [role='alert'] {
		color: var(--off);
	}

	.tuned strong {
		font-size: 1.25rem;
		color: var(--ink);
	}

	.live i {
		display: inline-block;
		width: 8px;
		height: 8px;
		margin-right: 0.4rem;
		border-radius: 50%;
		background: var(--off);
	}

	.controls {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	button {
		font: inherit;
		color: inherit;
		cursor: pointer;
	}

	button:disabled {
		opacity: 0.45;
		cursor: default;
	}

	button:focus-visible,
	select:focus-visible,
	input:focus-visible {
		outline: 2px solid var(--ink);
		outline-offset: 2px;
	}

	.icon {
		flex: none;
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: rgba(243, 239, 228, 0.1);
	}

	.icon svg {
		width: 22px;
		height: 22px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.go {
		min-height: 48px;
		padding: 0 1.4rem;
		border: 0;
		border-radius: 24px;
		background: var(--in-tune);
		color: #10231f;
		font-weight: 700;
		white-space: nowrap;
	}

	.plain {
		min-height: 44px;
		border: 0;
		background: none;
		text-decoration: underline;
		text-underline-offset: 3px;
	}

	.sheet,
	.results {
		position: absolute;
		z-index: 1;
		overflow-y: auto;
		background: var(--panel);
		box-shadow: 0 12px 48px rgba(8, 3, 30, 0.6);
	}

	.sheet {
		right: 0.75rem;
		bottom: calc(env(safe-area-inset-bottom) + 0.75rem);
		display: grid;
		gap: 1rem;
		width: min(24rem, calc(100% - 1.5rem));
		max-height: calc(100% - 1.5rem);
		padding: 1.25rem;
		border-radius: 20px;
		font-size: 0.9375rem;
	}

	.sheet label > span {
		display: flex;
		justify-content: space-between;
		margin-bottom: 0.6rem;
	}

	.sheet input[type='range'] {
		background: rgba(243, 239, 228, 0.2);
	}

	.sheet output {
		color: var(--soft);
		font-variant-numeric: tabular-nums;
	}

	.sheet small {
		display: block;
		margin-top: 0.5rem;
		font-size: 0.8125rem;
		line-height: 1.4;
		color: var(--soft);
	}

	fieldset {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 1rem;
		margin: 0;
		padding: 0;
		border: 0;
	}

	legend {
		margin-bottom: 0.4rem;
		padding: 0;
	}

	fieldset label,
	.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 36px;
	}

	.sheet input:is([type='radio'], [type='checkbox']) {
		width: 20px;
		height: 20px;
		margin: 0;
		accent-color: var(--in-tune);
	}

	.results {
		top: 50%;
		left: 50%;
		width: min(26rem, calc(100% - 1.5rem));
		max-height: calc(100% - 1rem);
		padding: 1.5rem;
		border-radius: 24px;
		text-align: center;
		transform: translate(-50%, -50%);
	}

	.stars svg {
		width: 3.25rem;
		fill: rgba(243, 239, 228, 0.16);
	}

	.stars svg:nth-child(2) {
		width: 4.25rem;
	}

	.stars .lit {
		fill: var(--close);
		animation: star 0.45s ease-out backwards;
	}

	@keyframes star {
		from {
			opacity: 0;
			transform: scale(0.3) rotate(-40deg);
		}
	}

	h2 {
		margin: 0.5rem 0 0;
		font-size: 1.375rem;
	}

	.total {
		margin: 0;
		font-size: 2.75rem;
		font-weight: 800;
		line-height: 1.2;
		font-variant-numeric: tabular-nums;
	}

	.total b {
		display: block;
		font-size: 0.9375rem;
		color: var(--close);
	}

	ul {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		margin: 0.75rem 0;
		padding: 0;
		list-style: none;
		font-size: 0.8125rem;
	}

	li strong {
		display: block;
		font-size: 1.375rem;
	}

	.perfect strong,
	.good strong {
		color: var(--in-tune);
	}

	.near strong {
		color: var(--close);
	}

	.miss strong {
		color: var(--off);
	}

	.choices {
		display: grid;
		gap: 0.25rem;
		margin-top: 1rem;
	}

	/* A phone on its side: every pixel of height goes to the score. */
	@media (max-height: 480px) {
		header,
		footer {
			padding-block: 0.25rem;
		}
		dl > div {
			display: flex;
			align-items: baseline;
			gap: 0.4rem;
		}
		dd {
			font-size: 1.25rem;
		}
		.progress {
			height: 20px;
		}
		.track {
			inset-block: 6px;
		}
		.go {
			min-height: 44px;
		}
		.choices {
			display: flex;
			flex-wrap: wrap;
			justify-content: center;
			gap: 0 1rem;
		}
	}

	@media (max-width: 560px) {
		footer {
			flex-direction: column;
			align-items: stretch;
		}
		.message {
			min-height: 2.4rem;
			text-align: center;
		}
		.controls {
			justify-content: center;
		}
	}

	@media (max-width: 560px) and (max-height: 480px) {
		footer {
			flex-direction: row;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.count,
		.stars .lit {
			animation: none;
		}
	}
</style>
