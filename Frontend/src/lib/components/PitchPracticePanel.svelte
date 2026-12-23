<script lang="ts">
	// Pitch mode's transport in the bottom dock, for both sub-modes, kept to
	// one slim row so the score gets the screen: Start / Stop, a thin cents
	// bar, and a count. Wait for note adds Hear note and Start over; sing
	// along shows its running count, then the last run's result as a chip.
	// The settings live behind the dock's settings button
	// (`PitchSettingsPopover`). Holds no session logic: the page owns a
	// `PitchModeController` or a `SingAlongController` and passes its
	// snapshot in.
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
		/** Read for the tolerance band only. */
		settings: PitchSessionSettings;
		onStart: () => void;
		onStop: () => void;
		onRestart?: () => void;
		/** Sounds the current target step without moving. Works with or
		 * without the mic listening. Wait-for-note only. */
		onHear?: () => void;
	}

	let { mic, session = null, sing = null, stepCount = 0, settings, onStart, onStop, onRestart, onHear }: Props = $props();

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
	let listening = $derived(mic === 'listening');
	let centsOff = $derived(sing ? sing.centsOff : (session?.centsOff ?? null));
	let position = $derived(needlePosition(centsOff));
	let inTune = $derived(centsOff !== null && Math.abs(centsOff) <= settings.toleranceCents);
	// The in-tune band on the bar, as a share of either half.
	let bandPct = $derived(Math.min(100, (settings.toleranceCents / 50) * 100));
	// Sing-along's count: in-tune notes out of the notes judged so far
	// ('unscored' ones were too short to judge, so they count for nothing).
	let judged = $derived(sing ? sing.tally.green + sing.tally.amber + sing.tally.red : 0);
	let lastRun = $derived(sing?.status === 'ended' && judged > 0);

	// The headphones hint: shown in sing-along until the singer dismisses it
	// or presses Start for the first time, then never again on this device.
	// Storage can be missing or throw (private windows, blocked site data);
	// the hint then just shows each visit.
	const HINT_KEY = 'divisi.singHeadphonesHintSeen';
	let hintSeen = $state(readHintSeen());
	function readHintSeen(): boolean {
		try {
			return localStorage.getItem(HINT_KEY) === '1';
		} catch {
			return false;
		}
	}
	function dismissHint() {
		hintSeen = true;
		try {
			localStorage.setItem(HINT_KEY, '1');
		} catch {
			// Remembered for this view only.
		}
	}
	let showHint = $derived(!!sing && !hintSeen && sing.status === 'idle' && !listening);

	function start() {
		if (sing) dismissHint();
		onStart();
	}
</script>

{#snippet hearButton()}
	{#if session && onHear}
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
	{/if}
{/snippet}

<div class="pitch-panel" data-testid="pitch-panel" data-mic={mic} data-submode={sing ? 'sing' : 'wait'}>
	{#if mic === 'denied' || mic === 'unavailable'}
		{#if mic === 'denied'}
			<button type="button" class="pitch-btn" onclick={start}>{m.piece_pitch_mic_retry()}</button>
		{/if}
		<p class="pitch-msg pitch-msg--error" role="alert">
			{mic === 'denied' ? m.piece_pitch_mic_denied() : m.piece_pitch_mic_unavailable()}
		</p>
		{@render hearButton()}
	{:else}
		{#if listening}
			<button type="button" class="pitch-btn" onclick={onStop}>{m.piece_sing_stop()}</button>
		{:else}
			<button type="button" class="pitch-btn pitch-btn--primary" disabled={mic === 'requesting'} onclick={start}>
				{sing ? m.piece_sing_start() : m.piece_pitch_mic_start()}
			</button>
		{/if}

		{#if mic === 'requesting'}
			<p class="pitch-msg">{m.piece_pitch_mic_requesting()}</p>
		{:else if !listening && lastRun && sing}
			<p class="pitch-msg">
				<span class="pitch-chip" data-testid="sing-last-run">
					{m.piece_sing_last_run({ good: sing.tally.green, judged })}
				</span>
			</p>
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
				<span class="tuner-end" aria-hidden="true">&#9839;</span>
				{#if listening}
					<span class="status" class:status--ok={matched} data-testid="pitch-status">
						{matched ? m.piece_pitch_matched() : centsOff === null ? '' : `${centsOff > 0 ? '+' : ''}${Math.round(centsOff)}`}
					</span>
				{/if}
			</div>
		{/if}

		{#if sing && listening}
			<span class="pitch-chip" data-testid="sing-count">{m.piece_sing_so_far({ good: sing.tally.green, judged })}</span>
		{:else if session}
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
	{/if}

	{#if showHint}
		<div class="pitch-toast" role="note">
			<p>{m.piece_sing_headphones()}</p>
			<button type="button" class="pitch-toast-close" onclick={dismissHint} aria-label={m.piece_sing_hint_dismiss()}>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<path d="M18 6 6 18M6 6l12 12" />
				</svg>
			</button>
		</div>
	{/if}
</div>

<style>
	/* One row, inside the page's bottom dock. Deliberately not positioned:
	   the hint toast places itself against the dock itself. */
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

	.pitch-icon-btn svg,
	.pitch-toast-close svg {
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

	.pitch-chip {
		flex-shrink: 0;
		display: inline-block;
		padding: 0.2rem 0.6rem;
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text);
		font-size: 0.75rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	.pitch-count {
		flex-shrink: 0;
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--text-muted);
	}

	/* Floats over the bottom of the score, so it costs the score no room. */
	.pitch-toast {
		position: absolute;
		left: 50%;
		bottom: calc(100% + 0.5rem);
		transform: translateX(-50%);
		width: max-content;
		max-width: min(26rem, calc(100% - 1.5rem));
		display: flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.25rem 0.25rem 0.25rem 0.85rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface);
		box-shadow: var(--shadow);
		z-index: 2;
	}

	.pitch-toast p {
		margin: 0;
		font-size: 0.8125rem;
		line-height: 1.3;
		color: var(--text);
	}

	.pitch-toast-close {
		flex-shrink: 0;
		width: 40px;
		height: 40px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: var(--radius-full);
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
	}
</style>
