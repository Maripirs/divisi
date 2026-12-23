<script lang="ts">
	// Pitch mode's settings, behind one button in the bottom dock so the dock
	// stays a single slim row: what the mode does, the tolerance, the hold and
	// any octave. The popover opens above the dock; a tap outside or Escape (the
	// page's key handler, via `open`) closes it. Deliberately not positioned
	// itself: the popover places itself against the dock.
	import { m } from '$lib/paraglide/messages';
	import type { PitchSessionSettings } from '$lib/practice/pitchSession';

	interface Props {
		open?: boolean;
		settings: PitchSessionSettings;
		onSettings: (settings: Partial<PitchSessionSettings>) => void;
	}

	let { open = $bindable(false), settings, onSettings }: Props = $props();

	function numberInput(e: Event): number | null {
		const value = Number((e.target as HTMLInputElement).value);
		return Number.isFinite(value) && value > 0 ? value : null;
	}
</script>

<button
	type="button"
	class="settings-btn"
	class:settings-btn--open={open}
	aria-label={m.piece_pitch_settings()}
	title={m.piece_pitch_settings()}
	aria-haspopup="dialog"
	aria-expanded={open}
	onclick={() => (open = !open)}
>
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
		<circle cx="16" cy="6" r="2" />
		<circle cx="10" cy="12" r="2" />
		<circle cx="18" cy="18" r="2" />
	</svg>
</button>

{#if open}
	<button type="button" class="settings-backdrop" tabindex="-1" aria-label={m.piece_pitch_settings_close()} onclick={() => (open = false)}
	></button>
	<div class="settings-pop" role="dialog" aria-label={m.piece_pitch_settings()}>
		<p class="settings-about">{m.piece_pitch_mic_intro()}</p>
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
		<label class="settings-check">
			<input
				type="checkbox"
				checked={settings.anyOctave}
				onchange={(e) => onSettings({ anyOctave: (e.target as HTMLInputElement).checked })}
			/>
			{m.piece_pitch_any_octave()}
		</label>
	</div>
{/if}

<style>
	.settings-btn {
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

	.settings-btn--open {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.settings-btn svg {
		width: 20px;
		height: 20px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.settings-backdrop {
		position: fixed;
		inset: 0;
		border: none;
		padding: 0;
		background: transparent;
		z-index: 3;
		cursor: default;
	}

	.settings-pop {
		position: absolute;
		right: 0.75rem;
		bottom: calc(100% + 0.5rem);
		width: min(20rem, calc(100% - 1.5rem));
		max-height: 70vh;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.85rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface);
		box-shadow: var(--shadow);
		z-index: 4;
		font-size: 0.8125rem;
		color: var(--text);
	}

	.settings-about {
		margin: 0;
		font-size: 0.75rem;
		line-height: 1.35;
		color: var(--text-muted);
	}

	label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		min-height: 40px;
	}

	input[type='number'] {
		width: 5rem;
		font: inherit;
		padding: 0.4rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface);
		color: var(--text);
	}

	.settings-check {
		justify-content: flex-start;
	}
</style>
