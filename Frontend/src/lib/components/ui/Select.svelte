<script lang="ts">
	import type { Snippet } from 'svelte';

	// The drawers' select skin: same height as the other drawer controls, so
	// it can sit beside a section heading (Your part, Voice). The options
	// are the children.
	let {
		value,
		onchange,
		label,
		children
	}: {
		value: string;
		onchange: (value: string) => void;
		label: string;
		children: Snippet;
	} = $props();
</script>

<select class="drawer-select" aria-label={label} {value} onchange={(e) => onchange(e.currentTarget.value)}>
	{@render children()}
</select>

<style>
	.drawer-select {
		min-width: 9rem;
		min-height: 36px;
		font: inherit;
		font-size: 0.875rem;
		font-weight: 600;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text);
		border-radius: var(--radius-md);
		padding: 0.4rem 0.6rem;
	}
</style>
