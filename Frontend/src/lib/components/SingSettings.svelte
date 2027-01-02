<script lang="ts">
	// The sing game's settings, as sections of a settings drawer: the piece
	// page's Practice Setup in Sing mode, or the standalone game's own
	// drawer. The game (`SingGame`) owns the state; this only shows it.
	// `show` picks the settings, the mic test, the folded Advanced part, or
	// all: the piece page puts the mic test, then Advanced, last in its drawer. The Visual delay and the timing are
	// per-device calibration, kept in the Settings drawer's Advanced section;
	// the Visual delay shows here too, to tune it while singing (one store,
	// `singCalibration`, so both places and the running game stay in step).
	import { m } from '$lib/paraglide/messages';
	import {
		PLAYHEAD_MS,
		setSingCalibration,
		type CountInWhen,
		type SingSettingsPanel,
		type Strictness
	} from '$lib/practice/game/singSettings';
	import { audioDiagnostics, resolveDirectOutput } from '$lib/audio/audioDiagnostics';
	import { resolvedTheme, VERDICT_INKS } from '$lib/theme';
	import Segmented, { type SegmentedOption } from '$lib/components/ui/Segmented.svelte';
	import Disclosure from '$lib/components/ui/Disclosure.svelte';
	import { advancedOpen, setAdvancedOpen } from '$lib/advancedSettings';

	let { game, show = 'all' }: { game: SingSettingsPanel; show?: 'all' | 'settings' | 'mic' | 'advanced' } = $props();
	let advanced = $state(advancedOpen());

	let inks = $derived(VERDICT_INKS[$resolvedTheme]);
	// Not `change()`: that pauses a run, and the delay is tuned while one plays.
	let directOutput = $derived(resolveDirectOutput($audioDiagnostics));

	const COUNT_IN_OPTIONS: SegmentedOption<CountInWhen>[] = $derived([
		{ value: 'off', label: m.sing_count_in_off() },
		{ value: 'start', label: m.sing_count_in_start() },
		{ value: 'always', label: m.sing_count_in_always() }
	]);
	const STRICTNESS_OPTIONS: SegmentedOption<Strictness>[] = $derived([
		{ value: 'easy', label: m.sing_strict_easy() },
		{ value: 'normal', label: m.sing_strict_normal() },
		{ value: 'hard', label: m.sing_strict_hard() }
	]);
</script>

{#if show === 'all' || show === 'settings'}
<section class="sing-settings">
	<h3>{m.piece_mode_sing()}</h3>
	{#if game.ready}
		{@const range = game.loopRange}
		<div class="row bars" role="group" aria-label={m.sing_loop()}>
			<span class="label">{m.sing_loop_bars()}</span>
			<select
				aria-label={m.sing_loop_from()}
				value={String(range.from)}
				onchange={(e) => game.setLoop({ from: Number(e.currentTarget.value), to: Math.max(range.to, Number(e.currentTarget.value)) })}
			>
				{#each game.barNumbers as number, bar (bar)}<option value={String(bar)}>{number}</option>{/each}
			</select>
			<span class="label">{m.sing_loop_through()}</span>
			<select
				aria-label={m.sing_loop_to()}
				value={String(Math.min(range.to, game.barNumbers.length - 1))}
				onchange={(e) => game.setLoop({ from: Math.min(range.from, Number(e.currentTarget.value)), to: Number(e.currentTarget.value) })}
			>
				{#each game.barNumbers as number, bar (bar)}<option value={String(bar)}>{number}</option>{/each}
			</select>
			<button type="button" class="btn" class:btn-primary={!game.loop} onclick={() => game.setLoop(game.loop ? null : range)}>
				{game.loop ? m.sing_loop_stop() : m.sing_loop_start()}
			</button>
		</div>
		{#if game.suggestion && (game.suggestion.from !== game.loop?.from || game.suggestion.to !== game.loop?.to)}
			{@const suggestion = game.suggestion}
			<p>
				{m.sing_suggest({ bars: game.barsLabel(suggestion) })}
				<button type="button" class="text-link" onclick={() => game.setLoop(suggestion)}>{m.sing_loop_them()}</button>
			</p>
		{/if}
	{/if}

	<div class="row">
		<span class="label" id="sing-count-in">{m.sing_count_in()}</span>
		<Segmented
			labelledby="sing-count-in"
			options={COUNT_IN_OPTIONS}
			value={game.settings.countIn}
			onchange={(countIn) => game.change({ countIn })}
		/>
	</div>

	<div class="row">
		<span class="label" id="sing-strict">{m.sing_strictness()}</span>
		<Segmented
			labelledby="sing-strict"
			options={STRICTNESS_OPTIONS}
			value={game.settings.strictness}
			onchange={(strictness) => game.change({ strictness })}
		/>
	</div>

	<label class="row check">
		<span class="label">{m.piece_pitch_any_octave()}</span>
		<input type="checkbox" checked={game.settings.anyOctave} onchange={(e) => game.change({ anyOctave: e.currentTarget.checked })} />
	</label>
</section>
{/if}

{#if show === 'all' || show === 'advanced'}
<!-- Folded like Settings' Advanced (and remembered with it): calibration
     most singers never touch. -->
<Disclosure title={m.settings_advanced()} bind:open={advanced} ontoggle={setAdvancedOpen}>
	<div class="sing-settings">
		<div class="row">
			<span class="label" id="sing-visual-delay">{m.settings_visual_delay()}</span>
			<span class="delay">
				<input
					type="range"
					aria-labelledby="sing-visual-delay"
					min={PLAYHEAD_MS.min}
					max={PLAYHEAD_MS.max}
					step="10"
					value={game.settings.playheadMs}
					oninput={(e) => setSingCalibration({ playheadMs: Number(e.currentTarget.value) }, directOutput)}
				/>
				<output>{m.sing_ms({ ms: game.settings.playheadMs })}</output>
			</span>
		</div>
		<p class="hint">{m.sing_playhead_hint()}</p>
	</div>
</Disclosure>
{/if}

{#if show === 'all' || show === 'mic'}
<section class="sing-settings" style:--in-tune={inks.green}>
	<div class="heading-row">
		<h3>{m.sing_mic()}</h3>
		<button type="button" class="btn" aria-label={game.testing ? undefined : m.sing_mic_test()} aria-pressed={game.testing} onclick={() => game.testMic(!game.testing)}>
			{game.testing ? m.sing_mic_test_stop() : m.sing_mic_test_short()}
		</button>
	</div>
	{#if game.testing}
		<div class="mic-test">
			<div class="meter" role="meter" aria-label={m.sing_mic_level()} aria-valuemin={0} aria-valuemax={1} aria-valuenow={game.meter}>
				<div style:width="{game.meter * 100}%"></div>
			</div>
			<output data-testid="mic-note">
				{#if game.heardNote}{game.heardNote.name} <small>{game.heardNote.cents > 0 ? '+' : ''}{game.heardNote.cents}</small>{:else}–{/if}
			</output>
		</div>
	{/if}
	{#if game.mic === 'denied'}<p role="alert">{m.piece_pitch_mic_denied()}</p>
	{:else if game.mic === 'unavailable'}<p role="alert">{m.piece_pitch_mic_unavailable()}</p>
	{:else if game.testing}<p>{m.sing_mic_test_hint()}</p>{/if}
</section>
{/if}

<style>
	/* The host drawer's section look (`ui/DrawerSection`):
	   one eyebrow heading, then compact rows, label left and control right. */
	h3 {
		margin: 0 0 0.625rem;
		color: var(--text-muted);
		font-size: 0.8125rem;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.heading-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		min-height: 36px;
	}

	.heading-row h3 {
		margin: 0;
	}

	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 0.75rem;
		min-height: 36px;
	}

	.delay {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		flex: 1;
		max-width: 14rem;
	}

	.delay input {
		flex: 1;
		min-width: 0;
	}

	.delay output {
		min-width: 3.5rem;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	.hint {
		margin: 0.25rem 0 0;
		color: var(--text-muted);
		font-size: 0.8125rem;
	}

	.row + .row,
	p + .row {
		margin-top: 0.5rem;
	}

	.label {
		flex: none;
		color: var(--text);
		font-size: 0.875rem;
		font-weight: 500;
	}

	p {
		margin: 0.5rem 0 0;
		font-size: 0.8125rem;
		line-height: 1.4;
		color: var(--text-muted);
	}

	button {
		font: inherit;
		cursor: pointer;
	}

	button:focus-visible,
	select:focus-visible,
	input:focus-visible {
		outline: 2px solid var(--accent);
	}

	output {
		color: var(--text-muted);
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		text-align: right;
	}

	select {
		min-width: 0;
		min-height: 36px;
		padding: 0.35rem 0.5rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface);
		color: var(--text);
		font: inherit;
		font-size: 0.875rem;
		font-weight: 600;
	}

	.text-link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font-size: 0.8125rem;
		font-weight: 650;
	}

	/* As `.btn` in `shell.css`, which the player pages don't load. */
	.btn {
		min-height: 36px;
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

	/* "Bars [1] to [4] [Loop]": the selects share what the words and the
	   button leave. */
	.bars {
		justify-content: flex-start;
		gap: 0.5rem;
	}

	.bars select {
		flex: 1 1 0;
	}

	.bars .btn {
		margin-left: 0.25rem;
	}

	.check {
		cursor: pointer;
	}

	.check input {
		width: 18px;
		height: 18px;
		margin: 0;
		accent-color: var(--accent);
	}

	.mic-test {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 4.5rem;
		align-items: center;
		gap: 0.75rem;
		margin-top: 0.5rem;
	}

	.mic-test output {
		font-size: 1.125rem;
		font-weight: 800;
		color: var(--text);
	}

	.mic-test small {
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--text-muted);
	}

	.meter {
		height: 8px;
		overflow: hidden;
		border-radius: var(--radius-full);
		background: var(--surface-2);
	}

	.meter div {
		height: 100%;
		border-radius: inherit;
		background: var(--in-tune);
		transition: width 0.08s linear;
	}
</style>
