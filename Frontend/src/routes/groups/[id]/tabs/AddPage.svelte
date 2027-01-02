<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import PickButton from '$lib/components/ui/PickButton.svelte';
	import { pageWrite } from '$lib/blocks/pageWrite';
	import { customTabKey } from '$lib/pageTabs';
	import { m } from '$lib/paraglide/messages';
	import type { SubmitFunction } from '@sveltejs/kit';
	import type { AddablePage, GroupTabKey } from '../groupTabs';

	/** The Pages card's "Add page": the built-in pages that are off, then a
	 * blank page, which asks for a title. A built-in page just joins the list
	 * above, ready to set who can open it. A blank one opens, since it has
	 * nothing on it yet. */
	let { addable, onOpen }: { addable: AddablePage[]; onOpen: (key: GroupTabKey) => void } = $props();

	let step = $state<'closed' | 'choosing' | 'naming'>('closed');
	let adding = $state(false);
	let error = $state<string | null>(null);
	let added = $state<string | null>(null);
	let trigger: HTMLButtonElement;
	let titleInput = $state<HTMLInputElement>();

	function toggle() {
		step = step === 'closed' ? 'choosing' : 'closed';
		error = null;
		added = null;
	}

	function close() {
		step = 'closed';
		error = null;
		trigger.focus();
	}

	async function startNaming() {
		step = 'naming';
		error = null;
		await tick();
		titleInput?.focus();
	}

	const submitAdd: SubmitFunction = (input) => {
		if (adding) return input.cancel();
		const page = addable.find((p) => p.page === input.formData.get('page'));
		return pageWrite({
			busy: (v) => (adding = v),
			error: (e) => (error = e),
			done: () => {
				close();
				added = page?.label ?? null;
			}
		})(input);
	};

	const submitCreate: SubmitFunction = (input) => {
		if (adding) return input.cancel();
		let slug = '';
		const settle = pageWrite({
			busy: (v) => (adding = v),
			error: (e) => (error = e),
			done: () => onOpen(customTabKey(slug))
		})(input);
		return async (settled) => {
			if (settled.result.type === 'success') slug = String(settled.result.data?.slug ?? '');
			if (typeof settle === 'function') await settle(settled);
		};
	};
</script>

<button type="button" class="btn btn-block" aria-expanded={step !== 'closed'} bind:this={trigger} onclick={toggle}>
	<span aria-hidden="true">+</span>
	{m.groups_add_page()}
</button>

{#if step === 'choosing'}
	<form class="choices" method="POST" action="?/addPage" use:enhance={submitAdd}>
		{#each addable as p (p.page)}
			<PickButton
				type="submit"
				name="page"
				value={p.page}
				label={p.label}
				description={p.description}
				disabled={adding}
			/>
		{/each}
		<PickButton
			label={m.groups_add_page_blank()}
			description={m.groups_add_page_blank_desc()}
			disabled={adding}
			onclick={startNaming}
		/>
	</form>
{:else if step === 'naming'}
	<form class="choices" method="POST" action="?/createCustomPage" use:enhance={submitCreate}>
		<label class="field">
			<span>{m.custom_page_title_field()}</span>
			<input
				name="title"
				required
				maxlength="60"
				placeholder={m.custom_page_title_placeholder()}
				bind:this={titleInput}
				onkeydown={(e) => {
					if (e.key === 'Escape') close();
				}}
			/>
		</label>
		<div class="btn-row">
			<button type="button" class="btn btn-outline" onclick={close}>{m.action_cancel()}</button>
			<button type="submit" class="btn btn-primary" disabled={adding}>{m.custom_page_create()}</button>
		</div>
	</form>
{/if}
{#if error}
	<p class="error" role="alert">{error}</p>
{/if}
{#if added}
	<p class="success" role="status">{m.groups_page_added({ page: added })}</p>
{/if}

<style>
	.choices {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
</style>
