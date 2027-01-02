<script lang="ts">
	import PickButton from '$lib/components/ui/PickButton.svelte';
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
			<PickButton icon={type.icon} label={type.label()} description={type.description()} onclick={() => onPick(key)} />
		{/each}
	</section>
{/if}
