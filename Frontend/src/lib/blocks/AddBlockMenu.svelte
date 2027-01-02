<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { BLOCK_TYPES } from './registry';

	/** One button per registered block type. On an empty page (`first`) they
	 * show right away, as the obvious next step. */
	let { first, onPick }: { first: boolean; onPick: (type: string) => void } = $props();
	let open = $state(false);
</script>

{#if !first}
	<button type="button" class="btn btn-block" aria-expanded={open} onclick={() => (open = !open)}>
		<span aria-hidden="true">+</span>
		{m.blocks_add()}
	</button>
{/if}
{#if first || open}
	<section class="card">
		<p class={first ? 'card-title' : 'card-eyebrow'}>{first ? m.blocks_add_first() : m.blocks_add_choose()}</p>
		{#each BLOCK_TYPES as [key, type] (key)}
			<button type="button" class="pick" onclick={() => onPick(key)}>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"><path d={type.icon} /></svg
				>
				<span>
					<span class="name">{type.label()}</span>
					<span class="card-meta">{type.description()}</span>
				</span>
			</button>
		{/each}
	</section>
{/if}

<style>
	.pick {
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

	.pick:hover {
		border-color: var(--accent);
	}

	.pick svg {
		flex: 0 0 auto;
		width: 1.25rem;
		height: 1.25rem;
		color: var(--accent);
	}

	.pick .name,
	.pick .card-meta {
		display: block;
	}

	.name {
		font-size: 0.9375rem;
		font-weight: 700;
	}
</style>
