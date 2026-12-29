<script module lang="ts">
	export interface SegmentedOption<T> {
		value: T;
		label: string;
		disabled?: boolean;
	}
</script>

<script lang="ts" generics="T">
	// One row of mutually exclusive pill options with a filled active state:
	// the drawers' Mix, Display, View, Theme and the like. Each option keeps
	// to one line and takes the width its label needs.
	let {
		options,
		value,
		onchange,
		label,
		labelledby
	}: {
		options: readonly SegmentedOption<T>[];
		value: T;
		onchange: (value: T) => void;
		/** The group's accessible name; or `labelledby` to point at a heading. */
		label?: string;
		labelledby?: string;
	} = $props();
</script>

<div class="segmented" role="group" aria-label={label} aria-labelledby={labelledby}>
	{#each options as option (option.value)}
		<button
			type="button"
			class:active={option.value === value}
			aria-pressed={option.value === value}
			disabled={option.disabled}
			onclick={() => onchange(option.value)}
		>
			{option.label}
		</button>
	{/each}
</div>

<style>
	.segmented {
		display: flex;
		gap: 2px;
		padding: 2px;
		background: var(--surface-2);
		border-radius: var(--radius-full);
	}

	.segmented button {
		flex: 1 1 auto;
		min-height: 32px;
		padding: 0.3rem 0.375rem;
		border: none;
		border-radius: var(--radius-full);
		background: transparent;
		color: var(--text-muted);
		font-size: 0.8125rem;
		font-weight: 600;
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color 0.15s ease,
			color 0.15s ease;
	}

	.segmented button.active {
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.segmented button:disabled {
		opacity: 0.4;
		cursor: default;
	}
</style>
