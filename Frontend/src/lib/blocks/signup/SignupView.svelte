<script lang="ts">
	import ConfirmButton from '$lib/components/ConfirmButton.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { BlockViewProps } from '../types';
	import type { SignupConfig } from '.';

	let { config, answers }: BlockViewProps<SignupConfig> = $props();
</script>

{#if config.title}
	<h3 class="card-title">{config.title}</h3>
{/if}
<ul class="items">
	{#each config.items as item (item.id)}
		{@const count = answers.counts[item.id] ?? 0}
		{@const mine = item.id in answers.mine}
		{@const full = item.limit !== null && count >= item.limit}
		<li class="item">
			<div class="head">
				<span class="text">{item.text}</span>
				<span class="count">
					{item.limit === null
						? m.blocks_signup_count({ count })
						: m.blocks_signup_count_of({ count, limit: item.limit })}
				</span>
			</div>
			{#if answers.people[item.id]?.length}
				<ul class="people" aria-label={m.blocks_signup_people({ item: item.text })}>
					{#each answers.people[item.id] as person, i (person.id ?? i)}
						<li class:removable={answers.admin}>
							<span class="name">{person.name}</span>
							{#if answers.admin && answers.canAnswer && person.id}
								{@const id = person.id}
								<ConfirmButton>
									{#snippet trigger(start)}
										<button
											type="button"
											class="text-link text-link--danger"
											aria-label={m.blocks_signup_remove_person({ name: person.name })}
											onclick={start}>{m.groups_page_remove()}</button
										>
									{/snippet}
									{#snippet confirm(cancel)}
										<span class="confirm">
											<button type="button" class="text-link" onclick={cancel}>{m.action_cancel()}</button>
											<button type="button" class="text-link text-link--danger" onclick={() => answers.remove(id)}>
												{m.blocks_signup_remove_yes()}
											</button>
										</span>
									{/snippet}
								</ConfirmButton>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if answers.canAnswer}
				<!-- One button in every state, and `aria-disabled` when full, so it
				     keeps the focus while the answer changes it. -->
				<button
					type="button"
					class="btn"
					class:btn-primary={!mine && !full}
					aria-disabled={full && !mine}
					aria-label="{mine ? m.groups_remove_me() : full ? m.blocks_signup_full() : m.responsibilities_sign_me_up()}: {item.text}"
					onclick={() => {
						if (mine) answers.withdraw(item.id);
						else if (!full) answers.answer(item.id);
					}}
				>
					{mine ? m.groups_remove_me() : full ? m.blocks_signup_full() : m.responsibilities_sign_me_up()}
				</button>
			{:else if full}
				<span class="count">{m.blocks_signup_full()}</span>
			{/if}
		</li>
	{/each}
</ul>

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.item {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.4rem;
		padding: 0.75rem 0;
		border-bottom: 1px solid var(--border);
	}

	.item:last-child {
		border-bottom: 0;
		padding-bottom: 0;
	}

	.head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
		width: 100%;
	}

	.text {
		min-width: 0;
		font-size: 0.9375rem;
		font-weight: 700;
		overflow-wrap: anywhere;
	}

	.count {
		flex: 0 0 auto;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	.people {
		display: flex;
		flex-wrap: wrap;
		gap: 0.15rem 0.4rem;
		width: 100%;
		font-size: 0.875rem;
	}

	.name {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.people li:not(.removable):not(:last-child) .name::after {
		content: ',';
	}

	.people .removable {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
		width: 100%;
		padding: 0.2rem 0;
	}

	.confirm {
		display: flex;
		flex: 0 0 auto;
		gap: 1rem;
	}

	.btn[aria-disabled='true'] {
		opacity: 0.55;
		cursor: default;
	}
</style>
