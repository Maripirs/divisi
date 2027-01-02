<script lang="ts">
	import ConfirmButton from '$lib/components/ConfirmButton.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { BlockViewProps } from '../types';
	import type { ChecklistConfig } from '.';
	import { readTicks, saveTicks } from './ticks';

	let { config, groupId, blockId }: BlockViewProps<ChecklistConfig> = $props();

	let ticks = $state.raw<ReadonlySet<string>>(new Set());
	let stored = $state(true);

	// In an effect, so the server renders it unticked and hydration agrees.
	$effect(() => {
		ticks = readTicks(groupId, blockId);
	});

	function save(next: Set<string>) {
		stored = saveTicks(groupId, blockId, next);
		ticks = next;
	}

	function toggle(itemId: string, on: boolean) {
		// From storage, so ticks made in another open tab aren't undone.
		const next = new Set(stored ? readTicks(groupId, blockId) : ticks);
		if (on) next.add(itemId);
		else next.delete(itemId);
		save(next);
	}
</script>

{#if config.title}
	<h3 class="card-title">{config.title}</h3>
{/if}
<ul>
	{#each config.items as item (item.id)}
		<li>
			<label class="checkline" class:done={ticks.has(item.id)}>
				<input
					type="checkbox"
					checked={ticks.has(item.id)}
					onchange={(e) => toggle(item.id, e.currentTarget.checked)}
				/>
				<span>{item.text}</span>
			</label>
		</li>
	{/each}
</ul>
<div class="foot">
	<p class="card-note" role="status">{stored ? m.blocks_checklist_local() : m.blocks_checklist_not_stored()}</p>
	{#if config.items.some((item) => ticks.has(item.id))}
		<ConfirmButton>
			{#snippet trigger(start)}
				<button type="button" class="text-link" onclick={start}>{m.blocks_checklist_clear()}</button>
			{/snippet}
			{#snippet confirm(cancel)}
				<span class="btn-row">
					<button type="button" class="text-link" onclick={cancel}>{m.action_cancel()}</button>
					<button type="button" class="text-link text-link--danger" onclick={() => save(new Set())}>
						{m.blocks_checklist_clear_confirm()}
					</button>
				</span>
			{/snippet}
		</ConfirmButton>
	{/if}
</div>

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.checkline {
		align-items: flex-start;
		padding: 0.45rem 0;
		font-size: 0.9375rem;
		overflow-wrap: anywhere;
	}

	.checkline input {
		flex: 0 0 auto;
		width: 1.25rem;
		height: 1.25rem;
		margin: 0;
	}

	.done span {
		color: var(--text-muted);
		text-decoration: line-through;
	}

	.foot {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.35rem 1rem;
	}

	.foot .btn-row {
		gap: 1rem;
	}
</style>
