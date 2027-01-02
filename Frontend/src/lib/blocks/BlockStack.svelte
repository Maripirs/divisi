<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import type { CustomPageOut } from '$lib/server/backendTypes';
	import BlockView from './BlockView.svelte';
	import type { AnswerTarget } from './answers';
	import { knownBlocks } from './blockOrder';

	/** A custom page to read and answer, for members and guests. Without a
	 * `target`, only to read. */
	let { page, target = null }: { page: CustomPageOut; target?: AnswerTarget | null } = $props();
	const blocks = $derived(knownBlocks(page.blocks));
</script>

<div class="content-narrow">
	{#each blocks as block (block.id)}
		<section class="card">
			<BlockView {block} {page} {target} />
		</section>
	{:else}
		<p class="empty">{m.custom_page_empty()}</p>
	{/each}
</div>
