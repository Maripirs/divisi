<script lang="ts">
	import { enhance } from '$app/forms';
	import { m } from '$lib/paraglide/messages';
	import type { PageBlockOut } from '$lib/server/backendTypes';
	import { pageWrite } from './pageWrite';
	import { BLOCK_TYPES } from './registry';

	/** The editor of one block, new (`block` unset) or existing, in its
	 * type's own Editor. Works on a copy until saved. */
	let {
		pageId,
		type: typeKey,
		block,
		onClose
	}: {
		pageId: string;
		type: string;
		block?: PageBlockOut;
		onClose: () => void;
	} = $props();

	// svelte-ignore state_referenced_locally
	const type = BLOCK_TYPES.get(typeKey);
	// svelte-ignore state_referenced_locally
	let config = $state(block ? $state.snapshot(block.config) : type?.emptyConfig());
	let saving = $state(false);
	let error = $state<string | null>(null);
	const configJson = $derived(JSON.stringify(config));
	/** Saving exactly this config would delete this many answers. */
	let atStake = $state<{ count: number; configJson: string } | null>(null);
	const agreed = $derived(atStake?.configJson === configJson ? atStake.count : 0);
	let root = $state<HTMLElement>();

	$effect(() => {
		root?.querySelector<HTMLElement>('textarea, input:not([type="hidden"])')?.focus();
	});
</script>

{#if type}
	<section class="card" bind:this={root} aria-label={type.label()}>
		<p class="card-eyebrow">{type.label()}</p>
		<form
			method="POST"
			action={block ? '?/updateBlock' : '?/addBlock'}
			use:enhance={pageWrite({
				busy: (v) => (saving = v),
				error: (e) => (error = e),
				done: onClose,
				atStake: (count) => {
					if (agreed) error = m.blocks_answers_grew();
					atStake = { count, configJson };
				}
			})}
		>
			<input type="hidden" name="pageId" value={pageId} />
			<input type="hidden" name={block ? 'blockId' : 'type'} value={block?.id ?? typeKey} />
			<input type="hidden" name="config" value={configJson} />
			<input type="hidden" name="removeResponses" value={agreed} />
			<type.Editor bind:config />
			{#if agreed}
				<p class="error" role="alert">{m.blocks_answers_lost_edit({ count: agreed })}</p>
			{/if}
			{#if error}
				<p class="error" role="alert">{error}</p>
			{/if}
			<div class="btn-row">
				<button type="button" class="btn btn-outline" onclick={onClose} disabled={saving}>{m.action_cancel()}</button>
				<button type="submit" class="btn {agreed ? 'btn-danger' : 'btn-primary'}" disabled={saving}>
					{saving ? m.reset_password_saving() : agreed ? m.blocks_answers_lost_save() : m.action_save()}
				</button>
			</div>
		</form>
	</section>
{/if}
