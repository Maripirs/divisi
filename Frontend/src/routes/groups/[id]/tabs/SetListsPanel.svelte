<script lang="ts">
	import { enhance } from '$app/forms';
	import ConfirmButton from '$lib/components/ConfirmButton.svelte';
	import type { LibraryEntryOut, SetListOut } from '$lib/server/backendTypes';
	import { lh } from '$lib/i18n';
	import { m } from '$lib/paraglide/messages';

	/** The group's set lists, above its tracks: everyone opens one in the
	 * performance view, admins also put them together. Members only see the
	 * panel once there is a list to open. */
	let {
		setLists,
		tracks,
		mode,
		error
	}: {
		setLists: SetListOut[];
		/** The group's own pieces, to pick from. */
		tracks: LibraryEntryOut[];
		mode: 'member' | 'admin';
		error?: string;
	} = $props();

	// The list being edited: `id: ''` is a new one. A copy, so nothing changes
	// until it is saved.
	let draft = $state<{ id: string; name: string; pieceIds: string[] } | null>(null);
	let saving = $state(false);
	let deleting = $state(false);

	const titleById = $derived(new Map(tracks.map((track) => [track.piece_id, track.title])));
	const available = $derived(
		tracks
			.filter((track) => !track.archived_at && !draft?.pieceIds.includes(track.piece_id))
			.sort((a, b) => a.title.localeCompare(b.title))
	);

	function edit(list: SetListOut): void {
		draft = { id: list.id, name: list.name, pieceIds: list.items.map((item) => item.piece_id) };
	}

	function titleOf(pieceId: string): string {
		const listed = setLists.flatMap((list) => list.items).find((item) => item.piece_id === pieceId);
		return titleById.get(pieceId) ?? listed?.title ?? '';
	}

	function move(index: number, by: number): void {
		if (!draft) return;
		const ids = [...draft.pieceIds];
		const [moved] = ids.splice(index, 1);
		ids.splice(index + by, 0, moved);
		draft.pieceIds = ids;
	}

	function addPiece(event: Event & { currentTarget: HTMLSelectElement }): void {
		const { value } = event.currentTarget;
		if (draft && value) draft.pieceIds = [...draft.pieceIds, value];
		event.currentTarget.value = '';
	}
</script>

{#snippet editor()}
	{#if draft}
		<form
			method="POST"
			action="?/saveSetList"
			use:enhance={() => {
				saving = true;
				return async ({ result, update }) => {
					saving = false;
					await update({ reset: false });
					if (result.type === 'success') draft = null;
				};
			}}
		>
			<input type="hidden" name="setListId" value={draft.id} />
			<label class="field">
				<span>{m.set_lists_name()}</span>
				<input name="name" required maxlength="120" bind:value={draft.name} placeholder={m.set_lists_name_placeholder()} />
			</label>

			<ol class="order">
				{#each draft.pieceIds as pieceId, index (pieceId)}
					{@const title = titleOf(pieceId)}
					<li>
						<input type="hidden" name="pieceId" value={pieceId} />
						<span class="number">{index + 1}</span>
						<span class="title">{title}</span>
						<button
							type="button"
							class="piece-action piece-action--sm"
							disabled={index === 0}
							onclick={() => move(index, -1)}
							aria-label={m.set_lists_move_up({ title })}>↑</button
						>
						<button
							type="button"
							class="piece-action piece-action--sm"
							disabled={index === draft.pieceIds.length - 1}
							onclick={() => move(index, 1)}
							aria-label={m.set_lists_move_down({ title })}>↓</button
						>
						<button
							type="button"
							class="piece-action piece-action--sm"
							onclick={() => draft && (draft.pieceIds = draft.pieceIds.filter((id) => id !== pieceId))}
							aria-label={m.set_lists_remove_piece({ title })}>✕</button
						>
					</li>
				{/each}
			</ol>

			{#if available.length > 0}
				<label class="field">
					<span>{m.set_lists_add_piece()}</span>
					<select onchange={addPiece}>
						<option value="">{m.set_lists_choose_piece()}</option>
						{#each available as track (track.piece_id)}
							<option value={track.piece_id}>{track.title}</option>
						{/each}
					</select>
				</label>
			{/if}

			{#if error}<p class="error">{error}</p>{/if}

			<div class="btn-row">
				<button type="submit" class="btn btn-primary" disabled={saving}>
					{saving ? m.reset_password_saving() : m.action_save()}
				</button>
				<button type="button" class="btn btn-outline" onclick={() => (draft = null)} disabled={saving}>
					{m.action_cancel()}
				</button>
			</div>
		</form>
		{#if draft.id}
			<ConfirmButton>
				{#snippet trigger(start)}
					<button type="button" class="text-link danger" onclick={start}>{m.set_lists_delete()}</button>
				{/snippet}
				{#snippet confirm(cancel)}
					<form
						method="POST"
						action="?/deleteSetList"
						class="btn-row"
						use:enhance={() => {
							deleting = true;
							return async ({ result, update }) => {
								deleting = false;
								await update();
								if (result.type === 'success') draft = null;
							};
						}}
					>
						<input type="hidden" name="setListId" value={draft?.id} />
						<span class="card-note">{m.set_lists_delete_confirm()}</span>
						<button type="submit" class="text-link danger" disabled={deleting}>{m.groups_delete()}</button>
						<button type="button" class="text-link" onclick={cancel} disabled={deleting}>{m.action_cancel()}</button>
					</form>
				{/snippet}
			</ConfirmButton>
		{/if}
	{/if}
{/snippet}

{#if setLists.length > 0 || mode === 'admin'}
	<section class="card set-lists" aria-labelledby="set-lists-title">
		<h2 class="card-eyebrow" id="set-lists-title">{m.set_lists_title()}</h2>
		{#if setLists.length === 0 && !draft}
			<p class="card-note">{m.set_lists_empty()}</p>
		{/if}
		<ul>
			{#each setLists as list (list.id)}
				<li>
					{#if draft?.id === list.id && mode === 'admin'}
						{@render editor()}
					{:else}
						<div class="list-line">
							<div class="list-info">
								<p class="card-title">{list.name}</p>
								<p class="card-meta">
									{list.items.length === 0
										? m.set_lists_no_pieces()
										: list.items.map((item) => item.title).join(' · ')}
								</p>
							</div>
							{#if mode === 'admin'}
								<button type="button" class="text-link" onclick={() => edit(list)}>{m.set_lists_edit()}</button>
							{/if}
							{#if list.items.length > 0}
								<a class="btn btn-primary" href={lh(`/perform/${list.id}`)}>{m.set_lists_open()}</a>
							{/if}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
		{#if mode === 'admin'}
			{#if draft?.id === ''}
				{@render editor()}
			{:else if !draft}
				<button type="button" class="text-link add" onclick={() => (draft = { id: '', name: '', pieceIds: [] })}>
					{m.set_lists_new()}
				</button>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.set-lists {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		margin-bottom: 1rem;
	}

	h2 {
		margin: 0;
	}

	ul,
	ol {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	ul > li + li {
		margin-top: 0.75rem;
		padding-top: 0.75rem;
		border-top: 1px solid var(--border);
	}

	.list-line {
		display: flex;
		align-items: center;
		gap: 1rem;
	}

	.list-info {
		flex: 1;
		min-width: 0;
	}

	.list-info .card-meta {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	form {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}

	form.btn-row {
		flex-direction: row;
		align-items: center;
	}

	.order {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}

	.order li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}

	.number {
		width: 1.5rem;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}

	.title {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.add {
		align-self: flex-start;
	}

	.danger {
		color: var(--danger);
	}
</style>
