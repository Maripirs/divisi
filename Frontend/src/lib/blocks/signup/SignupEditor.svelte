<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import ItemRows from '../ItemRows.svelte';
	import type { BlockEditorProps } from '../types';
	import { newItem, type SignupConfig } from '.';

	let { config = $bindable() }: BlockEditorProps<SignupConfig> = $props();
	const uid = $props.id();
</script>

<div class="field">
	<label for="{uid}-title">{m.blocks_checklist_title_field()}</label>
	<input id="{uid}-title" type="text" maxlength="120" bind:value={config.title} />
</div>

<ItemRows bind:items={config.items} heading={m.blocks_signup_items()} {newItem} max={50} maxlength={200}>
	{#snippet extra(item, i)}
		<input
			class="limit"
			type="number"
			inputmode="numeric"
			min="1"
			max="999"
			step="1"
			placeholder={m.blocks_signup_limit()}
			aria-label={m.blocks_signup_limit_label({ number: i + 1 })}
			bind:value={item.limit}
		/>
	{/snippet}
</ItemRows>
<p class="card-note">{m.blocks_signup_help()}</p>

<style>
	.field input,
	.limit {
		font-size: 1rem;
	}

	.limit {
		flex: 0 0 auto;
		width: 5.5rem;
		/* The arrows would cover the placeholder. */
		appearance: textfield;
	}

	.limit::-webkit-inner-spin-button {
		appearance: none;
	}
</style>
