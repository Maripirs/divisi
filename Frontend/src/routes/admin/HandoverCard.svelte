<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import type { Handover } from './types';

	/** The one time a set-password link is visible. Scrolls itself into view,
	 * since the form that produced it may be far down the page. */
	let { handover, ondone }: { handover: Handover; ondone: () => void } = $props();

	let card = $state<HTMLElement>();
	let linkInput = $state<HTMLInputElement>();
	let copied = $state(false);

	$effect(() => {
		void handover;
		copied = false;
		card?.scrollIntoView({ block: 'center' });
		card?.focus({ preventScroll: true });
	});

	async function copy() {
		try {
			await navigator.clipboard.writeText(handover.url ?? '');
			copied = true;
		} catch {
			// Clipboard access denied: leave it selected to copy by hand.
			linkInput?.select();
		}
	}
</script>

<section class="card card--highlight" bind:this={card} tabindex="-1" role="status">
	{#if handover.url}
		<p class="card-title">{m.admin_link_title({ name: handover.name })}</p>
		<p class="card-meta">{m.admin_link_body({ email: handover.email })}</p>
		<div class="field">
			<input
				type="text"
				readonly
				bind:this={linkInput}
				value={handover.url}
				aria-label={m.admin_link_title({ name: handover.name })}
				onfocus={(e) => e.currentTarget.select()}
			/>
		</div>
		<div class="btn-row">
			<button type="button" class="btn btn-primary" onclick={copy}>{copied ? m.admin_copied() : m.admin_copy()}</button>
			<button type="button" class="btn" onclick={ondone}>{m.admin_done()}</button>
		</div>
	{:else}
		<p class="card-title">{m.admin_result_title({ name: handover.name, group: handover.groupName })}</p>
		<p class="card-meta">{m.admin_result_existing({ email: handover.email })}</p>
		<div class="btn-row">
			<button type="button" class="btn" onclick={ondone}>{m.admin_done()}</button>
		</div>
	{/if}
</section>

<style>
	.card:focus {
		outline: none;
	}

	.card-title,
	.card-meta {
		overflow-wrap: anywhere;
	}
</style>
