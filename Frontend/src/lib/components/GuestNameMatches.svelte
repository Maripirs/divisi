<script lang="ts" module>
	export interface NameMatch {
		userId: string;
		title: string | null;
		joinedAt: string;
	}
</script>

<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { formatEventDate } from '$lib/utils/dates';

	/** B21 "is this you?": other guests already in this group under the name
	 * just typed. Confirming one sends its id along (`claimUserId`), so the
	 * Backend folds this device into that row instead of minting a
	 * duplicate. */
	let {
		name,
		matches,
		onConfirm,
		onDecline
	}: {
		name: string;
		matches: NameMatch[];
		onConfirm: (userId: string) => void;
		onDecline: () => void;
	} = $props();
</script>

<div class="name-match-block">
	<p class="card-note">{m.name_match_title()}</p>
	{#each matches as c (c.userId)}
		<div class="list-row name-match-row">
			<span>{name}</span>
			{#if c.title}
				<span class="dim">{c.title}</span>
			{:else}
				<span class="dim">{m.name_match_joined({ date: formatEventDate(c.joinedAt) })}</span>
			{/if}
			<button type="button" class="btn btn-outline" onclick={() => onConfirm(c.userId)}>
				{m.name_match_confirm()}
			</button>
		</div>
	{/each}
	<button type="button" class="text-link" onclick={onDecline}>
		{m.name_match_decline()}
	</button>
</div>

<style>
	.name-match-block {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}

	.name-match-row {
		flex-wrap: wrap;
		gap: 0.5rem;
	}
</style>
