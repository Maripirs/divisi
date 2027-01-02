<script lang="ts" generics="T extends { id: string; text: string }">
	import { tick, type Snippet } from 'svelte';
	import { m } from '$lib/paraglide/messages';

	/** An editor's list of one-line items: type, Enter for the next one, X to
	 * drop one. `extra` adds a control to each row. Blank rows are dropped by
	 * the Backend, so the last one may stay empty. */
	let {
		items = $bindable(),
		heading,
		newItem,
		max,
		maxlength,
		atLeast = 1,
		extra
	}: {
		items: T[];
		heading: string;
		newItem: () => T;
		max: number;
		maxlength: number;
		/** How many rows must be filled in to save. */
		atLeast?: number;
		extra?: Snippet<[T, number]>;
	} = $props();

	const uid = $props.id();
	let list: HTMLElement;
	const filled = $derived(items.filter((item) => item.text.trim()).length);

	async function focusItem(index: number) {
		await tick();
		list.querySelectorAll<HTMLInputElement>('input[type="text"]')[index]?.focus();
	}

	function insertAfter(index: number) {
		if (items.length >= max) return;
		items.splice(index + 1, 0, newItem());
		void focusItem(index + 1);
	}

	function remove(index: number) {
		items.splice(index, 1);
		if (items.length === 0) items.push(newItem());
		void focusItem(Math.min(index, items.length - 1));
	}

	function onKeydown(e: KeyboardEvent, index: number) {
		// Enter goes to a next item, like in any list, and doesn't save.
		if (e.key !== 'Enter' || e.isComposing) return;
		e.preventDefault();
		insertAfter(index);
	}
</script>

<div class="field" role="group" aria-labelledby="{uid}-items">
	<span class="card-eyebrow" id="{uid}-items">{heading}</span>
	<div class="items" bind:this={list}>
		{#each items as item, i (item.id)}
			<div class="item">
				<input
					type="text"
					{maxlength}
					aria-label={m.blocks_checklist_item({ number: i + 1 })}
					required={filled < atLeast && i < atLeast}
					bind:value={item.text}
					onkeydown={(e) => onKeydown(e, i)}
				/>
				{@render extra?.(item, i)}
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
		disabled={items.length >= max}
		onclick={() => insertAfter(items.length - 1)}>{m.blocks_checklist_item_add()}</button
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

	.item input[type='text'] {
		flex: 1;
		min-width: 0;
		/* Anything smaller makes iOS zoom in on focus. */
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
