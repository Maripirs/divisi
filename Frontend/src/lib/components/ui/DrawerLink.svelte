<script lang="ts">
	// A button-shaped navigation row with a trailing chevron, closing a
	// drawer (Settings' More, Practice Setup's Review & edit). `note` is a
	// dimmed hint on the right.
	let {
		href,
		label,
		note,
		onclick
	}: {
		href: string;
		label: string;
		note?: string;
		onclick?: () => void;
	} = $props();
</script>

<a class="drawer-link" {href} {onclick}>
	<span class="drawer-link-label">{label}</span>
	{#if note}<span class="drawer-link-note">{note}</span>{/if}
</a>

<style>
	.drawer-link {
		display: flex;
		align-self: stretch;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.75rem;
		padding: 0.65rem 0.9rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-2);
		color: var(--text);
		text-decoration: none;
	}

	.drawer-link-label {
		flex: 1;
		min-width: 0;
	}

	.drawer-link-note {
		color: var(--text-muted);
		font-size: 0.8125rem;
		white-space: nowrap;
	}

	.drawer-link::after {
		content: '';
		flex: 0 0 auto;
		width: 7px;
		height: 7px;
		border-top: 2px solid currentColor;
		border-right: 2px solid currentColor;
		transform: rotate(45deg);
		opacity: 0.6;
	}

	.drawer-link:hover {
		border-color: var(--accent);
	}
</style>
