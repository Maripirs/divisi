<script lang="ts">
	import type { Snippet } from 'svelte';

	// A square, SVG-only button. The label is required: it is the button's
	// accessible name and its tooltip. `tinted` gives it a resting fill, for
	// a control that should read as a button before any hover (a drawer's
	// close button).
	let {
		label,
		onclick,
		tinted = false,
		children
	}: {
		label: string;
		onclick: () => void;
		tinted?: boolean;
		children: Snippet;
	} = $props();
</script>

<button type="button" class="icon-btn" class:icon-btn--tinted={tinted} aria-label={label} title={label} {onclick}>
	{@render children()}
</button>

<style>
	.icon-btn {
		flex-shrink: 0;
		width: 36px;
		height: 36px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--text);
		cursor: pointer;
	}

	.icon-btn--tinted {
		background: var(--surface-2);
	}

	.icon-btn:hover:where(:not(:disabled)) {
		background: var(--surface-2);
	}

	.icon-btn--tinted:hover:where(:not(:disabled)) {
		background: color-mix(in srgb, var(--accent) 14%, var(--surface-2));
	}

	.icon-btn :global(svg) {
		width: 21px;
		height: 21px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
</style>
