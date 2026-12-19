<script lang="ts">
	// Pitch mode's bottom-bar panel, for both sub-modes: the mic permission
	// flow, a tuner-style cents needle and the settings are shared. In
	// wait-for-note it adds the hold bar, Hear note and Start over; in
	// sing-along, Start / Stop of a scored run and a running count. Holds no
	// session logic: the page owns a `PitchModeController` or a
	// `SingAlongController` and passes its snapshot in.
	import { m } from '$lib/paraglide/messages';
	import { matchedStepIndex, needlePosition, type MicStatus } from '$lib/practice/pitchMode';
	import type { PitchSessionSettings, PitchSessionState } from '$lib/practice/pitchSession';
	import type { SingAlongState } from '$lib/practice/singAlong';

	interface Props {
		mic: MicStatus;
		/** Wait-for-note's session. Exactly one of `session` and `sing` is
		 * given, and it picks the sub-mode. */
		session?: PitchSessionState | null;
		/** Sing-along's run state. */
		sing?: SingAlongState<unknown> | null;
		stepCount?: number;
		settings: PitchSessionSettings;
		onStart: () => void;
		onStop: () => void;
		onRestart?: () => void;
		/** Sounds the current target step without moving. Works with or
		 * without the mic listening. Wait-for-note only. */
		onHear?: () => void;
		onSettings: (settings: Partial<PitchSessionSettings>) => void;
	}

	let {
		mic,
		session = null,
		sing = null,
		stepCount = 0,
		settings,
		onStart,
		onStop,
		onRestart,
		onHear,
		onSettings
	}: Props = $props();

	// The session never rests on a rest step, so only 'finished' has no
	// target to hear.
	let canHear = $derived(!!session && session.status !== 'finished');

	// 'matched' lasts a single frame, far too short to see, so the green
	// "in tune" flash is held for a moment after any match.
	const MATCH_FLASH_MS = 600;
	let flashing = $state(false);
	let flashTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		if (!session || matchedStepIndex(session) === null) return;
		flashing = true;
		clearTimeout(flashTimer);
		flashTimer = setTimeout(() => (flashing = false), MATCH_FLASH_MS);
	});
	$effect(() => () => clearTimeout(flashTimer));
	let finished = $derived(!!session && session.status === 'finished' && matchedStepIndex(session) !== null);
	let matched = $derived(finished || flashing);
	let centsOff = $derived(sing ? sing.centsOff : (session?.centsOff ?? null));
	let position = $derived(needlePosition(centsOff));
	let inTune = $derived(centsOff !== null && Math.abs(centsOff) <= settings.toleranceCents);
	// The in-tune band on the dial, as a share of either half.
	let bandPct = $derived(Math.min(100, (settings.toleranceCents / 50) * 100));
	// Sing-along's count: in-tune notes out of the notes judged so far
	// ('unscored' ones were too short to judge, so they count for nothing).
	let judged = $derived(sing ? sing.tally.green + sing.tally.amber + sing.tally.red : 0);
	let lastRun = $derived(sing?.status === 'ended' && judged > 0);

	function numberInput(e: Event): number | null {
		const value = Number((e.target as HTMLInputElement).value);
		return Number.isFinite(value) && value > 0 ? value : null;
	}
</script>

{#snippet hearButton()}
	{#if session && onHear}
		<button type="button" class="pitch-btn" disabled={!canHear} onclick={onHear} data-testid="pitch-hear">
			{m.piece_pitch_hear()}
		</button>
	{/if}
{/snippet}

<div class="pitch-panel" data-testid="pitch-panel" data-mic={mic} data-submode={sing ? 'sing' : 'wait'}>
	{#if mic === 'prompt' || mic === 'requesting'}
		{#if mic === 'requesting'}
			<p class="pitch-msg">{m.piece_pitch_mic_requesting()}</p>
		{:else if sing}
			{#if lastRun && sing}
				<p class="pitch-msg" data-testid="sing-last-run">{m.piece_sing_last_run({ good: sing.tally.green, judged })}</p>
			{:else}
				<p class="pitch-msg">{m.piece_sing_intro()}</p>
			{/if}
			<p class="pitch-hint">{m.piece_sing_headphones()}</p>
		{:else}
			<p class="pitch-msg">{m.piece_pitch_mic_intro()}</p>
		{/if}
		<div class="pitch-actions">
			<button type="button" class="pitch-btn pitch-btn--primary" disabled={mic === 'requesting'} onclick={onStart}>
				{sing ? m.piece_sing_start() : m.piece_pitch_mic_start()}
			</button>
			{@render hearButton()}
		</div>
	{:else if mic === 'denied' || mic === 'unavailable'}
		<p class="pitch-msg pitch-msg--error" role="alert">
			{mic === 'denied' ? m.piece_pitch_mic_denied() : m.piece_pitch_mic_unavailable()}
		</p>
		<div class="pitch-actions">
			{#if mic === 'denied'}
				<button type="button" class="pitch-btn" onclick={onStart}>{m.piece_pitch_mic_retry()}</button>
			{/if}
			{@render hearButton()}
		</div>
	{:else}
		<div
			class="tuner"
			class:tuner--in-tune={inTune}
			class:tuner--matched={matched}
			role="meter"
			aria-label={m.piece_pitch_tuner()}
			aria-valuemin={-50}
			aria-valuemax={50}
			aria-valuenow={centsOff === null ? 0 : Math.round(centsOff)}
			data-testid="pitch-tuner"
		>
			<div class="dial">
				<div class="band" style:left="{50 - bandPct / 2}%" style:width="{bandPct}%"></div>
				{#if session}
					<div class="hold" style:width="{session.holdProgress * 100}%"></div>
				{/if}
				<div
					class="needle"
					class:needle--idle={position === null}
					style:left="{50 + (position ?? 0) * 50}%"
					data-testid="pitch-needle"
				></div>
			</div>
			<div class="dial-labels">
				<span>{m.piece_pitch_flat()}</span>
				{#if finished}
					<span class="status status--ok" data-testid="pitch-status">{m.piece_pitch_finished()}</span>
				{:else if matched}
					<span class="status status--ok" data-testid="pitch-status">{m.piece_pitch_matched()}</span>
				{:else}
					<span class="status" data-testid="pitch-status">
						{centsOff === null ? '' : `${centsOff > 0 ? '+' : ''}${Math.round(centsOff)}`}
					</span>
				{/if}
				<span>{m.piece_pitch_sharp()}</span>
			</div>
		</div>
		<div class="pitch-actions">
			{#if sing}
				<button type="button" class="pitch-btn" onclick={onStop}>{m.piece_sing_stop()}</button>
				<span class="pitch-count" data-testid="sing-count">
					{m.piece_sing_so_far({ good: sing.tally.green, judged })}
				</span>
			{:else if session}
				{@render hearButton()}
				<button type="button" class="pitch-btn" onclick={onRestart}>{m.piece_pitch_restart()}</button>
				<button type="button" class="pitch-btn" onclick={onStop}>{m.piece_pitch_stop()}</button>
				<span class="pitch-count" data-testid="step-count">
					{m.piece_step_position({ current: Math.min(session.stepIndex + 1, stepCount), total: stepCount })}
				</span>
			{/if}
		</div>
	{/if}

	<details class="pitch-settings">
		<summary>{m.piece_pitch_settings()}</summary>
		<label>
			{m.piece_pitch_tolerance()}
			<input
				type="number"
				min="5"
				max="100"
				step="5"
				value={settings.toleranceCents}
				onchange={(e) => {
					const v = numberInput(e);
					if (v !== null) onSettings({ toleranceCents: v });
				}}
			/>
		</label>
		{#if session}
			<label>
				{m.piece_pitch_hold()}
				<input
					type="number"
					min="50"
					max="3000"
					step="50"
					value={settings.holdMs}
					onchange={(e) => {
						const v = numberInput(e);
						if (v !== null) onSettings({ holdMs: v });
					}}
				/>
			</label>
		{/if}
		<label class="pitch-check">
			<input
				type="checkbox"
				checked={settings.anyOctave}
				onchange={(e) => onSettings({ anyOctave: (e.target as HTMLInputElement).checked })}
			/>
			{m.piece_pitch_any_octave()}
		</label>
	</details>
</div>

<style>
	.pitch-panel {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
		--ok: #2e9d57;
	}

	.pitch-msg {
		margin: 0;
		font-size: 0.875rem;
		text-align: center;
		color: var(--text);
	}

	.pitch-hint {
		margin: 0;
		font-size: 0.75rem;
		text-align: center;
		color: var(--text-muted);
	}

	.pitch-msg--error {
		color: var(--danger);
	}

	.pitch-btn {
		font: inherit;
		font-size: 0.875rem;
		font-weight: 600;
		min-height: 40px;
		padding: 0.4rem 1rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text);
		cursor: pointer;
	}

	.pitch-btn--primary {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.pitch-btn:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.tuner {
		width: min(100%, 24rem);
	}

	.dial {
		position: relative;
		height: 28px;
		border-radius: var(--radius-full);
		background: var(--surface-2);
		overflow: hidden;
	}

	.band {
		position: absolute;
		top: 0;
		bottom: 0;
		background: color-mix(in srgb, var(--ok) 20%, transparent);
	}

	.hold {
		position: absolute;
		left: 0;
		bottom: 0;
		height: 3px;
		background: var(--ok);
	}

	.needle {
		position: absolute;
		top: 2px;
		bottom: 2px;
		width: 4px;
		margin-left: -2px;
		border-radius: 2px;
		background: var(--text);
		transition: left 60ms linear;
	}

	.needle--idle {
		opacity: 0.25;
	}

	.tuner--in-tune .needle,
	.tuner--matched .needle {
		background: var(--ok);
	}

	.dial-labels {
		display: flex;
		justify-content: space-between;
		font-size: 0.75rem;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}

	.status--ok {
		color: var(--ok);
		font-weight: 700;
	}

	.pitch-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		align-items: center;
		gap: 0.75rem;
	}

	.pitch-count {
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--text-muted);
	}

	.pitch-settings {
		font-size: 0.8125rem;
		color: var(--text);
	}

	.pitch-settings summary {
		cursor: pointer;
		color: var(--text-muted);
		text-align: center;
	}

	.pitch-settings label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-top: 0.4rem;
	}

	.pitch-settings input[type='number'] {
		width: 5rem;
		font: inherit;
		padding: 0.25rem 0.4rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface);
		color: var(--text);
	}

	.pitch-check {
		justify-content: flex-start;
	}
</style>
