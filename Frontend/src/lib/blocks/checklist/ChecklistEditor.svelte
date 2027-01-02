<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import ItemRows from '../ItemRows.svelte';
	import type { BlockEditorProps } from '../types';
	import { newItem, type ChecklistConfig } from '.';

	let { config = $bindable() }: BlockEditorProps<ChecklistConfig> = $props();
	const uid = $props.id();
</script>

<div class="field">
	<label for="{uid}-title">{m.blocks_checklist_title_field()}</label>
	<input id="{uid}-title" type="text" maxlength="120" bind:value={config.title} />
</div>

<ItemRows bind:items={config.items} heading={m.blocks_checklist_items()} {newItem} max={100} maxlength={300} />

<style>
	.field input {
		font-size: 1rem;
	}
</style>
