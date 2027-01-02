<script lang="ts">
	import type { HTMLButtonAttributes } from 'svelte/elements';

	/** One choice in a list of things to add: a name, what it is, and maybe an
	 * icon (SVG path data, drawn as a 24x24 outline). */
	let {
		label,
		description,
		icon,
		...rest
	}: { label: string; description: string; icon?: string } & HTMLButtonAttributes = $props();
</script>

<button type="button" {...rest}>
	{#if icon}
		<svg
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"><path d={icon} /></svg
		>
	{/if}
	<span>
		<span class="name">{label}</span>
		<span class="card-meta">{description}</span>
	</span>
</button>

<style>
	button {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		width: 100%;
		min-height: 2.75rem;
		padding: 0.65rem 0.9rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-2);
		color: var(--text);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	button:hover:not(:disabled) {
		border-color: var(--accent);
	}

	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	svg {
		flex: 0 0 auto;
		width: 1.25rem;
		height: 1.25rem;
		color: var(--accent);
	}

	.name,
	.card-meta {
		display: block;
	}

	.name {
		font-size: 0.9375rem;
		font-weight: 700;
	}
</style>
