<script lang="ts">
	// Pitch mode's transport in the bottom dock, kept to one slim row so the
	// score gets the screen: Start / Stop, a thin cents bar with the hold,
	// Hear note, Start over and a count. Sing along at tempo is the sing game
	// on its own page (the dock links to it). The settings live behind the
	// dock's settings button (`PitchSettingsPopover`). Holds no session
	// logic: the page owns a `PitchModeController` and passes its snapshot in.
	import { m } from '$lib/paraglide/messages';
	import { matchedStepIndex, needlePosition, type MicStatus } from '$lib/practice/pitchMode';
	import type { PitchSessionSettings, PitchSessionState } from '$lib/practice/pitchSession';

	interface Props {
		mic: MicStatus;
		session: PitchSessionState;
		stepCount: number;
		/** Read for the tolerance band only. */
		settings: PitchSessionSettings;
		onStart: () => void;
		onStop: () => void;
		onRestart: () => void;
		/** Sounds the current target step without moving. Works with or
		 * without the mic listening. */
		onHear: () => void;
	}

	let { mic, session, stepCount, settings, onStart, onStop, onRestart, onHear }: Props = $props();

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
	let listening = $derived(mic === 'listening');
	let centsOff = $derived(session.centsOff);
	let position = $derived(needlePosition(centsOff));
	let inTune = $derived(centsOff !== null && Math.abs(centsOff) <= settings.toleranceCents);
	// The in-tune band on the bar, as a share of either half.
	let bandPct = $derived(Math.min(100, (settings.toleranceCents / 50) * 100));
</script>

{#snippet hearButton()}
	<button
		type="button"
		class="pitch-icon-btn"
		disabled={!canHear}
		onclick={onHear}
		aria-label={m.piece_pitch_hear()}
		title={m.piece_pitch_hear()}
		data-testid="pitch-hear"
	>
		<svg viewBox="0 0 24 24" aria-hidden="true">
			<path d="M11 5 6 9H3v6h3l5 4z" />
			<path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
		</svg>
	</button>
{/snippet}

<div class="pitch-panel" data-testid="pitch-panel" data-mic={mic}>
	{#if mic === 'denied' || mic === 'unavailable'}
		{#if mic === 'denied'}
			<button type="button" class="pitch-btn" onclick={onStart}>{m.piece_pitch_mic_retry()}</button>
		{/if}
		<p class="pitch-msg pitch-msg--error" role="alert">
			{mic === 'denied' ? m.piece_pitch_mic_denied() : m.piece_pitch_mic_unavailable()}
		</p>
		{@render hearButton()}
	{:else}
		{#if listening}
			<button type="button" class="pitch-btn" onclick={onStop}>{m.piece_sing_stop()}</button>
		{:else}
			<button type="button" class="pitch-btn pitch-btn--primary" disabled={mic === 'requesting'} onclick={onStart}>
				{m.piece_pitch_mic_start()}
			</button>
		{/if}

		{#if mic === 'requesting'}
			<p class="pitch-msg">{m.piece_pitch_mic_requesting()}</p>
		{:else if finished}
			<p class="pitch-msg pitch-msg--ok" data-testid="pitch-status">{m.piece_pitch_finished()}</p>
		{:else}
			<div
				class="tuner"
				class:tuner--idle={!listening}
				class:tuner--in-tune={inTune}
				class:tuner--matched={matched}
				role="meter"
				aria-label={m.piece_pitch_tuner()}
				aria-valuemin={-50}
				aria-valuemax={50}
				aria-valuenow={centsOff === null ? 0 : Math.round(centsOff)}
				data-testid={listening ? 'pitch-tuner' : undefined}
			>
				<span class="tuner-end" aria-hidden="true">&#9837;</span>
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
				<span class="tuner-end" aria-hidden="true">&#9839;</span>
				{#if listening}
					<span class="status" class:status--ok={matched} data-testid="pitch-status">
						{matched ? m.piece_pitch_matched() : centsOff === null ? '' : `${centsOff > 0 ? '+' : ''}${Math.round(centsOff)}`}
					</span>
				{/if}
			</div>
		{/if}

		{@render hearButton()}
		{#if listening}
			<button
				type="button"
				class="pitch-icon-btn"
				onclick={onRestart}
				aria-label={m.piece_pitch_restart()}
				title={m.piece_pitch_restart()}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<path d="M3 12a9 9 0 1 0 3-6.7" />
					<path d="M3 4v5h5" />
				</svg>
			</button>
			<span class="pitch-count" data-testid="step-count">
				{m.piece_step_position({ current: Math.min(session.stepIndex + 1, stepCount), total: stepCount })}
			</span>
		{/if}
	{/if}
</div>

<style>
	/* One row, inside the page's bottom dock. */
	.pitch-panel {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
		--ok: #2e9d57;
	}

	.pitch-msg {
		flex: 1;
		min-width: 0;
		margin: 0;
		font-size: 0.8125rem;
		line-height: 1.25;
		color: var(--text-muted);
	}

	.pitch-msg--error {
		color: var(--danger);
		font-size: 0.75rem;
	}

	.pitch-msg--ok {
		color: var(--ok);
		font-weight: 700;
	}

	.pitch-btn {
		flex-shrink: 0;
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
		white-space: nowrap;
	}

	.pitch-btn--primary {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.pitch-btn:disabled,
	.pitch-icon-btn:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.pitch-icon-btn {
		flex-shrink: 0;
		width: 40px;
		height: 40px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--border);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text);
		cursor: pointer;
	}

	.pitch-icon-btn svg {
		width: 20px;
		height: 20px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	/* The cents bar: a thin track with the in-tune band, flat and sharp
	   marks at the ends, and the reading beside it. */
	.tuner {
		flex: 1;
		min-width: 4.5rem;
		max-width: 24rem;
		display: flex;
		align-items: center;
		gap: 0.35rem;
		margin-inline: auto;
	}

	.tuner--idle {
		opacity: 0.45;
	}

	.tuner-end {
		flex-shrink: 0;
		font-size: 0.875rem;
		line-height: 1;
		color: var(--text-muted);
	}

	.dial {
		position: relative;
		flex: 1;
		min-width: 0;
		height: 12px;
		border-radius: var(--radius-full);
		background: var(--surface-2);
		overflow: hidden;
	}

	.band {
		position: absolute;
		top: 0;
		bottom: 0;
		background: color-mix(in srgb, var(--ok) 25%, transparent);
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
		top: 0;
		bottom: 0;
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

	.status {
		flex: 0 0 auto;
		min-width: 2.25rem;
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--text-muted);
		text-align: right;
	}

	.status--ok {
		color: var(--ok);
		font-weight: 700;
	}

	.pitch-count {
		flex-shrink: 0;
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--text-muted);
	}
</style>
