<script lang="ts">
	// The sing game's settings, as one section of a settings drawer: the
	// piece page's Practice Setup in Sing mode, or the standalone game's own
	// drawer. The game (`SingGame`) owns the state; this only shows it.
	import { SING_TIMING_VISIBLE } from '$lib/features';
	import { m } from '$lib/paraglide/messages';
	import type { CountInWhen, SingSettingsPanel, Strictness } from '$lib/practice/game/singSettings';
	import { resolvedTheme, VERDICT_INKS } from '$lib/theme';

	let { game }: { game: SingSettingsPanel } = $props();

	let inks = $derived(VERDICT_INKS[$resolvedTheme]);
</script>

<section class="sing-settings" style:--in-tune={inks.green}>
	<h3>{m.piece_mode_sing()}</h3>
	<h4>{m.sing_loop()}</h4>
	{#if game.ready}
		{@const range = game.loopRange}
		<div class="bars">
			<label>
				{m.sing_loop_from()}
				<select value={String(range.from)} onchange={(e) => game.setLoop({ from: Number(e.currentTarget.value), to: Math.max(range.to, Number(e.currentTarget.value)) })}>
					{#each game.barNumbers as number, bar (bar)}<option value={String(bar)}>{number}</option>{/each}
				</select>
			</label>
			<label>
				{m.sing_loop_to()}
				<select
					value={String(Math.min(range.to, game.barNumbers.length - 1))}
					onchange={(e) => game.setLoop({ from: Math.min(range.from, Number(e.currentTarget.value)), to: Number(e.currentTarget.value) })}
				>
					{#each game.barNumbers as number, bar (bar)}<option value={String(bar)}>{number}</option>{/each}
				</select>
			</label>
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
		{:else if !game.suggestion}
			<p>{m.sing_loop_hint()}</p>
		{/if}
	{/if}

	<h4 id="sing-count-in">{m.sing_count_in()}</h4>
	<div class="segmented" role="group" aria-labelledby="sing-count-in">
		{#each [['off', m.sing_count_in_off()], ['start', m.sing_count_in_start()], ['always', m.sing_count_in_always()]] as [value, label] (value)}
			<button
				type="button"
				class:active={game.settings.countIn === value}
				aria-pressed={game.settings.countIn === value}
				onclick={() => game.change({ countIn: value as CountInWhen })}>{label}</button
			>
		{/each}
	</div>

	<h4 id="sing-strict">{m.sing_strictness()}</h4>
	<div class="segmented" role="group" aria-labelledby="sing-strict">
		{#each [['easy', m.sing_strict_easy()], ['normal', m.sing_strict_normal()], ['hard', m.sing_strict_hard()]] as [value, label] (value)}
			<button
				type="button"
				class:active={game.settings.strictness === value}
				aria-pressed={game.settings.strictness === value}
				onclick={() => game.change({ strictness: value as Strictness })}>{label}</button
			>
		{/each}
	</div>
	<label class="check">
		<input type="checkbox" checked={game.settings.anyOctave} onchange={(e) => game.change({ anyOctave: e.currentTarget.checked })} />{m.piece_pitch_any_octave()}
	</label>

	<h4>{m.sing_mic()}</h4>
	<div class="mic-test">
		<button type="button" class="btn" aria-pressed={game.testing} onclick={() => game.testMic(!game.testing)}>
			{game.testing ? m.sing_mic_test_stop() : m.sing_mic_test()}
		</button>
		{#if game.testing}
			<div class="meter" role="meter" aria-label={m.sing_mic_level()} aria-valuemin={0} aria-valuemax={1} aria-valuenow={game.meter}>
				<div style:width="{game.meter * 100}%"></div>
			</div>
			<output data-testid="mic-note">
				{#if game.heardNote}{game.heardNote.name} <small>{game.heardNote.cents > 0 ? '+' : ''}{game.heardNote.cents}</small>{:else}–{/if}
			</output>
		{/if}
	</div>
	{#if game.mic === 'denied'}<p role="alert">{m.piece_pitch_mic_denied()}</p>
	{:else if game.mic === 'unavailable'}<p role="alert">{m.piece_pitch_mic_unavailable()}</p>
	{:else}<p>{m.sing_mic_test_hint()}</p>{/if}

	{#if SING_TIMING_VISIBLE}
		<h4>{m.sing_timing()}</h4>
		<div class="timing">
			<input
				type="range"
				aria-label={m.sing_timing()}
				min="-200"
				max="400"
				step="10"
				value={game.settings.timingMs}
				onchange={(e) => game.setTiming(Number(e.currentTarget.value))}
			/>
			<output>{m.sing_ms({ ms: game.settings.timingMs })}</output>
		</div>
		<p>{m.sing_timing_hint()}</p>
	{/if}

	<p>{m.sing_drag_hint()}</p>
</section>

<style>
	/* The host drawer's section look (the piece page's `.menu-section`), with
	   a smaller heading for each setting inside. */
	h3 {
		margin: 0 0 0.5rem;
		color: var(--text-muted);
		font-size: 0.8125rem;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	h4 {
		margin: 1rem 0 0.4rem;
		color: var(--text);
		font-size: 0.875rem;
		font-weight: 650;
	}

	h3 + h4 {
		margin-top: 0;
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
		padding: 0.4rem 0.6rem;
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

	.btn:hover {
		border-color: var(--accent);
		background: var(--surface-2);
	}

	.btn-primary,
	.btn-primary:hover {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.bars {
		display: grid;
		grid-template-columns: 1fr 1fr auto;
		align-items: end;
		gap: 0.6rem;
	}

	.bars label {
		display: grid;
		gap: 0.25rem;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	.segmented {
		display: flex;
		gap: 2px;
		padding: 3px;
		border-radius: var(--radius-full);
		background: var(--surface-2);
	}

	.segmented button {
		flex: 1;
		min-height: 34px;
		padding: 0.4rem 0.5rem;
		border: 0;
		border-radius: var(--radius-full);
		background: transparent;
		color: var(--text-muted);
		font-size: 0.8125rem;
		font-weight: 600;
	}

	.segmented .active {
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 36px;
		margin-top: 0.5rem;
		font-size: 0.875rem;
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
		grid-template-columns: auto minmax(0, 1fr) 4.5rem;
		align-items: center;
		gap: 0.75rem;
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

	.timing {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 3.5rem;
		align-items: center;
		gap: 0.6rem;
	}

	.timing input {
		display: block;
		margin: 0;
	}
</style>
