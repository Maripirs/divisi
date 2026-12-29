<script lang="ts">
	// An on/off row: a full-width button with a check box, `role="switch"`.
	// Bind `checked`, or pass it with `onchange` for a store-backed value.
	let {
		label,
		checked = $bindable(false),
		onchange
	}: {
		label: string;
		checked?: boolean;
		onchange?: (checked: boolean) => void;
	} = $props();

	function toggle() {
		checked = !checked;
		onchange?.(checked);
	}
</script>

<button type="button" class="toggle-row" class:active={checked} role="switch" aria-checked={checked} onclick={toggle}>
	<span class="toggle-row-box" aria-hidden="true"></span>
	{label}
</button>

<style>
	.toggle-row {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		width: 100%;
		min-height: 36px;
		padding: 0.4rem 0.7rem;
		margin-bottom: 0.5rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface);
		color: var(--text);
		font: inherit;
		font-size: 0.875rem;
		font-weight: 600;
		text-align: left;
		cursor: pointer;
	}

	.toggle-row:last-child {
		margin-bottom: 0;
	}

	.toggle-row-box {
		flex: none;
		width: 1.1rem;
		height: 1.1rem;
		border: 2px solid var(--border);
		border-radius: 0.35rem;
		background: var(--surface-2);
	}

	.toggle-row.active {
		border-color: var(--accent);
		background: color-mix(in srgb, var(--accent) 12%, transparent);
		color: var(--accent);
	}

	.toggle-row.active .toggle-row-box {
		border-color: var(--accent);
		background: var(--accent);
		box-shadow: inset 0 0 0 3px var(--surface);
	}
</style>
