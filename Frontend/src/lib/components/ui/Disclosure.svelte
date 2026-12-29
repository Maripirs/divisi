<script lang="ts">
	import type { Snippet } from 'svelte';

	// A drawer section that starts folded: its eyebrow heading is a button
	// (`aria-expanded`) that shows or hides the region under it. Settings'
	// Advanced. Bind `open`, or pass `ontoggle` to remember it.
	let {
		title,
		open = $bindable(false),
		ontoggle,
		children
	}: {
		title: string;
		open?: boolean;
		ontoggle?: (open: boolean) => void;
		children: Snippet;
	} = $props();

	const id = $props.id();

	function toggle() {
		open = !open;
		ontoggle?.(open);
	}
</script>

<section class="disclosure">
	<h3>
		<button type="button" id="{id}-button" aria-expanded={open} aria-controls="{id}-region" onclick={toggle}>
			{title}
			<span class="disclosure-chevron" class:open aria-hidden="true"></span>
		</button>
	</h3>
	<div id="{id}-region" class="disclosure-region" role="region" aria-labelledby="{id}-button" hidden={!open}>
		{#if open}{@render children()}{/if}
	</div>
</section>

<style>
	/* The heading reads as `DrawerSection`'s eyebrow; the whole row is the
	   tap target. */
	h3 {
		margin: 0;
	}

	button {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		width: 100%;
		min-height: 36px;
		padding: 0;
		border: none;
		background: none;
		color: var(--text-muted);
		font: inherit;
		font-size: 0.8125rem;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		text-align: left;
		cursor: pointer;
	}

	button:hover {
		color: var(--text);
	}

	button:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
		border-radius: var(--radius-md);
	}

	.disclosure-chevron {
		flex: none;
		width: 7px;
		height: 7px;
		margin-right: 0.35rem;
		border-right: 2px solid currentColor;
		border-bottom: 2px solid currentColor;
		transform: translateY(-2px) rotate(45deg);
		transition: transform 0.15s ease;
	}

	.disclosure-chevron.open {
		transform: translateY(2px) rotate(-135deg);
	}

	.disclosure-region {
		margin-top: 0.625rem;
	}

	@media (prefers-reduced-motion: reduce) {
		.disclosure-chevron {
			transition: none;
		}
	}
</style>
