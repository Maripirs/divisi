<script lang="ts">
	import type { Snippet } from 'svelte';

	// One section of a drawer: an eyebrow heading, then its controls. With
	// `control`, that control sits beside the heading on one row (Tempo,
	// Your part). `sub` makes it a second heading inside a section (Display
	// under Mix), with no divider of its own.
	let {
		title,
		headingId,
		sub = false,
		control,
		children
	}: {
		title: string;
		headingId?: string;
		sub?: boolean;
		control?: Snippet;
		children?: Snippet;
	} = $props();
</script>

<svelte:element this={sub ? 'div' : 'section'} class="drawer-section" class:drawer-section--sub={sub}>
	{#if control}
		<div class="section-row">
			<h3 id={headingId}>{title}</h3>
			{@render control()}
		</div>
	{:else}
		<h3 id={headingId}>{title}</h3>
	{/if}
	{@render children?.()}
</svelte:element>

<style>
	h3 {
		margin: 0 0 0.625rem;
		color: var(--text-muted);
		font-size: 0.8125rem;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.section-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		min-height: 36px;
	}

	.section-row h3 {
		margin: 0;
	}

	.drawer-section--sub {
		margin-top: 1rem;
	}

	/* A sub-section right under its parent's heading needs no extra gap. */
	h3 + :global(.drawer-section--sub) {
		margin-top: 0;
	}
</style>
