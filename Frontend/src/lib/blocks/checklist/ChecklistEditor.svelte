<script lang="ts">
	import { tick } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import type { BlockEditorProps } from '../types';
	import { newItem, type ChecklistConfig } from '.';

	let { config = $bindable() }: BlockEditorProps<ChecklistConfig> = $props();

	const MAX_ITEMS = 100;
	const uid = $props.id();
	let list: HTMLElement;

	async function focusItem(index: number) {
		await tick();
		list.querySelectorAll('input')[index]?.focus();
	}

	function insertAfter(index: number) {
		if (config.items.length >= MAX_ITEMS) return;
		config.items.splice(index + 1, 0, newItem());
		void focusItem(index + 1);
	}

	function remove(index: number) {
		config.items.splice(index, 1);
		if (config.items.length === 0) config.items.push(newItem());
		void focusItem(Math.min(index, config.items.length - 1));
	}

	function onKeydown(e: KeyboardEvent, index: number) {
		// Enter goes to a next item, like in any list, and doesn't save.
		if (e.key !== 'Enter' || e.isComposing) return;
		e.preventDefault();
		insertAfter(index);
	}
</script>

<div class="field">
	<label for="{uid}-title">{m.blocks_checklist_title_field()}</label>
	<input id="{uid}-title" type="text" maxlength="120" bind:value={config.title} />
</div>

<div class="field" role="group" aria-labelledby="{uid}-items">
	<span class="card-eyebrow" id="{uid}-items">{m.blocks_checklist_items()}</span>
	<div class="items" bind:this={list}>
		{#each config.items as item, i (item.id)}
			<div class="item">
				<input
					type="text"
					maxlength="300"
					aria-label={m.blocks_checklist_item({ number: i + 1 })}
					required={i === 0 && !config.items.some((other) => other.text.trim())}
					bind:value={item.text}
					onkeydown={(e) => onKeydown(e, i)}
				/>
				<button
					type="button"
					class="piece-action"
					aria-label={m.blocks_checklist_item_remove({ number: i + 1 })}
					onclick={() => remove(i)}
				>
					<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
						<path d="M6 6l12 12M18 6L6 18" />
					</svg>
				</button>
			</div>
		{/each}
	</div>
	<button
		type="button"
		class="text-link add"
		disabled={config.items.length >= MAX_ITEMS}
		onclick={() => insertAfter(config.items.length - 1)}>{m.blocks_checklist_item_add()}</button
	>
</div>

<style>
	.items {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}

	.item {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}

	.item input {
		flex: 1;
		min-width: 0;
	}

	.field input {
		font-size: 1rem;
	}

	.item svg {
		margin: 0;
	}

	.add {
		align-self: flex-start;
		padding: 0.5rem 0;
	}
</style>
