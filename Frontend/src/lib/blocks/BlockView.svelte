<script lang="ts">
	import type { PageBlockOut } from '$lib/server/backendTypes';
	import { BLOCK_TYPES } from './registry';

	/** One block, by its registry entry. Nothing for an unknown type. */
	let { block, groupId }: { block: PageBlockOut; groupId: string } = $props();
	const type = $derived(BLOCK_TYPES.get(block.type));
</script>

{#if type}
	<type.View config={block.config} {groupId} blockId={block.id} />
{/if}
