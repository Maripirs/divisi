<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import ItemRows from '../ItemRows.svelte';
	import type { BlockEditorProps } from '../types';
	import { newOption, type PollConfig } from '.';

	let { config = $bindable() }: BlockEditorProps<PollConfig> = $props();
	const uid = $props.id();
</script>

<div class="field">
	<label for="{uid}-question">{m.blocks_poll_question()}</label>
	<input id="{uid}-question" type="text" required maxlength="200" bind:value={config.question} />
</div>

<ItemRows
	bind:items={config.options}
	heading={m.blocks_poll_options()}
	newItem={newOption}
	max={20}
	maxlength={200}
	atLeast={2}
/>
<label class="checkline">
	<input type="checkbox" bind:checked={config.multiple} />
	<span>{m.blocks_poll_multiple()}</span>
</label>
<p class="card-note">{m.blocks_poll_help()}</p>

<style>
	.field input {
		font-size: 1rem;
	}
</style>
