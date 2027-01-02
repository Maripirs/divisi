<script lang="ts">
	import { parseRichText, type Inline } from './richText';

	let { source }: { source: string } = $props();
	const blocks = $derived(parseRichText(source));
</script>

{#snippet inline(nodes: Inline[])}
	{#each nodes as node}
		{#if node.kind === 'text'}{node.text}{:else if node.kind === 'link'}<a
				href={node.href}
				target="_blank"
				rel="noopener noreferrer">{@render inline(node.children)}</a
			>{:else if node.kind === 'bold'}<strong>{@render inline(node.children)}</strong
			>{:else}<em>{@render inline(node.children)}</em>{/if}
	{/each}
{/snippet}

<div class="rich-text note-markdown">
	{#each blocks as block}
		{#if block.kind === 'list'}
			<ul>
				{#each block.lines as line}<li>{@render inline(line)}</li>{/each}
			</ul>
		{:else}
			<p>{#each block.lines as line, i}{#if i > 0}<br />{/if}{@render inline(line)}{/each}</p>
		{/if}
	{/each}
</div>

<style>
	.rich-text {
		font-size: 0.9375rem;
		line-height: 1.5;
		color: var(--text);
		overflow-wrap: anywhere;
	}

	.rich-text a {
		color: var(--accent);
	}
</style>
