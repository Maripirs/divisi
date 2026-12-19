<script lang="ts">
	// Pitch mode's bottom-bar panel: the mic permission flow, a tuner-style
	// cents needle, and the session settings. Holds no session logic: the
	// page owns a `PitchModeController` and passes its snapshot in.
	import { m } from '$lib/paraglide/messages';
	import { matchedStepIndex, needlePosition, type MicStatus } from '$lib/practice/pitchMode';
	import type { PitchSessionSettings, PitchSessionState } from '$lib/practice/pitchSession';

	interface Props {
		mic: MicStatus;
		session: PitchSessionState;
		stepCount: number;
		settings: PitchSessionSettings;
		onStart: () => void;
		onStop: () => void;
		onRestart: () => void;
		/** Sounds the current target step without moving. Works with or
		 * without the mic listening. */
		onHear: () => void;
		onSettings: (settings: Partial<PitchSessionSettings>) => void;
	}

	let { mic, session, stepCount, settings, onStart, onStop, onRestart, onHear, onSettings }: Props = $props();

	// The session never rests on a rest step, so only 'finished' has no
	// target to hear.
	let canHear = $derived(session.status !== 'finished');

	// 'matched' lasts a single frame, far too short to see, so the green
	// "in tune" flash is held for a moment after any match.
	const MATCH_FLASH_MS = 600;
	let flashing = $state(false);
	let flashTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		if (matchedStepIndex(session) === null) return;
		flashing = true;
		clearTimeout(flashTimer);
		flashTimer = setTimeout(() => (flashing = false), MATCH_FLASH_MS);
	});
	$effect(() => () => clearTimeout(flashTimer));
	let finished = $derived(session.status === 'finished' && matchedStepIndex(session) !== null);
	let matched = $derived(finished || flashing);
	let position = $derived(needlePosition(session.centsOff));
	let inTune = $derived(session.centsOff !== null && Math.abs(session.centsOff) <= settings.toleranceCents);
	// The in-tune band on the dial, as a share of either half.
	let bandPct = $derived(Math.min(100, (settings.toleranceCents / 50) * 100));

	function numberInput(e: Event): number | null {
		const value = Number((e.target as HTMLInputElement).value);
		return Number.isFinite(value) && value > 0 ? value : null;
	}
</script>

{#snippet hearButton()}
	<button type="button" class="pitch-btn" disabled={!canHear} onclick={onHear} data-testid="pitch-hear">
		{m.piece_pitch_hear()}
	</button>
{/snippet}

<div class="pitch-panel" data-testid="pitch-panel" data-mic={mic}>
	{#if mic === 'prompt' || mic === 'requesting'}
		<p class="pitch-msg">{mic === 'prompt' ? m.piece_pitch_mic_intro() : m.piece_pitch_mic_requesting()}</p>
		<div class="pitch-actions">
			<button type="button" class="pitch-btn pitch-btn--primary" disabled={mic === 'requesting'} onclick={onStart}>
				{m.piece_pitch_mic_start()}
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
			aria-valuenow={session.centsOff === null ? 0 : Math.round(session.centsOff)}
			data-testid="pitch-tuner"
		>
			<div class="dial">
				<div class="band" style:left="{50 - bandPct / 2}%" style:width="{bandPct}%"></div>
				<div class="hold" style:width="{session.holdProgress * 100}%"></div>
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
						{session.centsOff === null ? '' : `${session.centsOff > 0 ? '+' : ''}${Math.round(session.centsOff)}`}
					</span>
				{/if}
				<span>{m.piece_pitch_sharp()}</span>
			</div>
		</div>
		<div class="pitch-actions">
			{@render hearButton()}
			<button type="button" class="pitch-btn" onclick={onRestart}>{m.piece_pitch_restart()}</button>
			<button type="button" class="pitch-btn" onclick={onStop}>{m.piece_pitch_stop()}</button>
			<span class="pitch-count" data-testid="step-count">
				{m.piece_step_position({ current: Math.min(session.stepIndex + 1, stepCount), total: stepCount })}
			</span>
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
