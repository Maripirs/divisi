<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import type { CustomPageOut } from '$lib/server/backendTypes';
	import BlockView from './BlockView.svelte';
	import { knownBlocks } from './blockOrder';

	/** A custom page to read, for members and guests. */
	let { page }: { page: CustomPageOut } = $props();
	const blocks = $derived(knownBlocks(page.blocks));
</script>

<div class="content-narrow">
	{#each blocks as block (block.id)}
		<section class="card">
			<BlockView {block} groupId={page.group_id} />
		</section>
	{:else}
		<p class="empty">{m.custom_page_empty()}</p>
	{/each}
</div>
