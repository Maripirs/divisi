<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { m } from '$lib/paraglide/messages';
	import type { CustomPageOut } from '$lib/server/backendTypes';
	import AddBlockMenu from './AddBlockMenu.svelte';
	import BlockForm from './BlockForm.svelte';
	import BlockView from './BlockView.svelte';
	import { latestBlock, type AnswerTarget } from './answers';
	import { knownBlocks, movedOrder } from './blockOrder';
	import { pageWrite } from './pageWrite';
	import { BLOCK_TYPES } from './registry';

	/** A custom page in admin view: rename it, and add, edit, move and delete
	 * its blocks. Knows nothing about any one block type. */
	let { page, target }: { page: CustomPageOut; target: AnswerTarget | null } = $props();

	const blocks = $derived(knownBlocks(page.blocks));

	let root: HTMLElement;
	let renaming = $state(false);
	let titleDraft = $state('');
	let titleInput = $state<HTMLInputElement>();
	/** The block being edited, or the type of the one being added. One at a
	 * time, and the other controls wait, so no draft is lost by accident. */
	let editing = $state<{ id: string } | { type: string } | null>(null);
	let deletingId = $state<string | null>(null);
	/** How many answers go with the block being deleted, as last heard. */
	let atStake = $state(0);
	let busy = $state(false);
	let error = $state<string | null>(null);
	/** The move just made, for screen readers. */
	let moved = $state('');

	function askAgain(count: number) {
		atStake = count;
		error = m.blocks_answers_grew();
	}

	const write = (done?: () => void | Promise<void>) =>
		pageWrite({ busy: (v) => (busy = v), error: (e) => (error = e), done, refreshOnFailure: true, atStake: askAgain });

	async function focus(selector: string) {
		await tick();
		root.querySelector<HTMLElement>(selector)?.focus();
	}

	async function startRenaming() {
		titleDraft = page.title;
		error = null;
		renaming = true;
		await tick();
		titleInput?.select();
	}

	function closeEditor() {
		const id = editing && 'id' in editing ? editing.id : blocks.at(-1)?.id;
		editing = null;
		void focus(`[data-edit="${id}"]`);
	}

	async function afterMove(id: string, by: -1 | 1) {
		moved = m.blocks_moved({ position: blocks.findIndex((b) => b.id === id) + 1, count: blocks.length });
		// The pressed button moved along with its block. At either end it is
		// disabled, so its twin takes the focus.
		await focus(`[data-move="${id}:${by}"]:not(:disabled), [data-move="${id}:${-by}"]:not(:disabled)`);
	}
</script>

{#snippet moveButton(id: string, by: -1 | 1, label: string, icon: string)}
	{@const order = movedOrder(page.blocks, id, by)}
	<form method="POST" action="?/reorderBlocks" use:enhance={write(() => afterMove(id, by))}>
		<input type="hidden" name="pageId" value={page.id} />
		<input type="hidden" name="blockIds" value={order?.join(',')} />
		<button type="submit" class="piece-action" data-move="{id}:{by}" disabled={!order} aria-label={label} title={label}>
			<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<path d={icon} />
			</svg>
		</button>
	</form>
{/snippet}

<div class="content-narrow" bind:this={root}>
	<div class="page-head">
		{#if renaming}
			<form method="POST" action="?/renameCustomPage" use:enhance={write(() => ((renaming = false), focus('[data-rename]')))}>
				<input type="hidden" name="pageId" value={page.id} />
				<label class="field">
					<span>{m.custom_page_title_field()}</span>
					<input name="title" required maxlength="60" bind:value={titleDraft} bind:this={titleInput} />
				</label>
				<div class="btn-row">
					<button type="button" class="btn btn-outline" onclick={() => (renaming = false)}>{m.action_cancel()}</button>
					<button type="submit" class="btn btn-primary" disabled={busy}>{m.action_save()}</button>
				</div>
			</form>
		{:else}
			<h2 tabindex="-1">{page.title}</h2>
			<button type="button" class="text-link" data-rename onclick={startRenaming}>{m.custom_page_rename()}</button>
		{/if}
	</div>
	<p class="card-note">
		{page.audience === 'everyone' ? m.custom_page_open_to_everyone() : m.custom_page_open_to_members()}
	</p>
	{#if error && !deletingId}
		<p class="error" role="alert">{error}</p>
	{/if}
	<p class="moved" aria-live="polite">{moved}</p>

	{#each blocks as block (block.id)}
		{#if editing && 'id' in editing && editing.id === block.id}
			<BlockForm pageId={page.id} type={block.type} {block} onClose={closeEditor} />
		{:else}
			{@const label = BLOCK_TYPES.get(block.type)?.label() ?? ''}
			<section class="card">
				{#if !editing}
					<div class="controls">
						<p class="card-eyebrow">{label}</p>
						{@render moveButton(block.id, -1, m.blocks_move_up({ block: label }), 'M12 19V5M6 11l6-6 6 6')}
						{@render moveButton(block.id, 1, m.blocks_move_down({ block: label }), 'M12 5v14M6 13l6 6 6-6')}
						<button
							type="button"
							class="text-link"
							data-edit={block.id}
							aria-label={m.blocks_edit({ block: label })}
							onclick={() => ((editing = { id: block.id }), (deletingId = null), (error = null))}>{m.drawer_edit()}</button
						>
						<button
							type="button"
							class="text-link text-link--danger"
							aria-label={m.blocks_delete({ block: label })}
							aria-expanded={deletingId === block.id}
							onclick={() => {
								atStake = latestBlock(block).response_count;
								error = null;
								deletingId = deletingId === block.id ? null : block.id;
							}}>{m.groups_delete()}</button
						>
					</div>
					{#if deletingId === block.id}
						<form
							class="confirm"
							method="POST"
							action="?/deleteBlock"
							use:enhance={write(() => ((deletingId = null), focus('h2')))}
						>
							<input type="hidden" name="pageId" value={page.id} />
							<input type="hidden" name="blockId" value={block.id} />
							<input type="hidden" name="removeResponses" value={atStake} />
							<p class="error" aria-live="polite">
								{m.blocks_delete_confirm()}
								{#if atStake}{m.blocks_answers_lost({ count: atStake })}{/if}
							</p>
							{#if error}
								<p class="error" role="alert">{error}</p>
							{/if}
							<div class="btn-row">
								<button type="button" class="btn btn-outline" onclick={() => (deletingId = null)}>{m.action_cancel()}</button>
								<button type="submit" class="btn btn-danger" disabled={busy}>{m.blocks_delete_yes()}</button>
							</div>
						</form>
					{/if}
				{/if}
				<BlockView {block} {page} {target} admin />
			</section>
		{/if}
	{/each}

	{#if editing && 'type' in editing}
		<BlockForm pageId={page.id} type={editing.type} onClose={closeEditor} />
	{:else if !editing}
		<AddBlockMenu
			first={blocks.length === 0}
			onPick={(type) => ((editing = { type }), (deletingId = null), (error = null))}
		/>
	{/if}
</div>

<style>
	.page-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
	}

	.page-head form {
		flex: 1;
	}

	h2 {
		margin: 0;
		font-size: 1.125rem;
		font-weight: 800;
		color: var(--text);
		overflow-wrap: anywhere;
	}

	h2:focus {
		outline: none;
	}

	.controls {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}

	.controls .card-eyebrow {
		flex: 1;
	}

	.controls .piece-action:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.controls .piece-action svg {
		width: 1.1rem;
		height: 1.1rem;
		margin: 0;
	}

	/* Read out, not shown: the block visibly moved. */
	.moved {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
