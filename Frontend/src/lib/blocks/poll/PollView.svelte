<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import type { BlockViewProps } from '../types';
	import type { PollConfig } from '.';

	let { config, answers }: BlockViewProps<PollConfig> = $props();

	const uid = $props.id();
	const total = $derived(config.options.reduce((sum, option) => sum + (answers.counts[option.id] ?? 0), 0));
</script>

<h3 class="card-title" id="{uid}-question">{config.question}</h3>
{#if answers.canAnswer}
	<p class="card-note" id="{uid}-hint">{config.multiple ? m.blocks_poll_hint_multiple() : m.blocks_poll_hint_single()}</p>
{/if}
<ul aria-labelledby="{uid}-question">
	{#each config.options as option (option.id)}
		{@const count = answers.counts[option.id] ?? 0}
		{@const mine = option.id in answers.mine}
		{@const names = answers.admin ? (answers.people[option.id] ?? []) : []}
		<li>
			<button
				type="button"
				class="option"
				class:mine
				aria-pressed={mine}
				disabled={!answers.canAnswer}
				style:--share="{total ? (100 * count) / total : 0}%"
				onclick={() => (mine ? answers.withdraw(option.id) : answers.answer(option.id))}
			>
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					{#if mine}<path d="M5 12.5l4.5 4.5L19 7.5" />{/if}
				</svg>
				<span class="text">{option.text}</span>
				<span class="count" aria-label={m.blocks_poll_votes({ count })}>{count}</span>
			</button>
			{#if names.length}
				<p class="card-meta">{names.map((person) => person.name).join(', ')}</p>
			{/if}
		</li>
	{/each}
</ul>

<style>
	ul {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.option {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		width: 100%;
		min-height: 2.75rem;
		padding: 0.55rem 0.9rem 0.55rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: linear-gradient(var(--surface-2), var(--surface-2)) no-repeat 0 0 / var(--share) 100%;
		color: var(--text);
		font: inherit;
		font-size: 0.9375rem;
		text-align: left;
		cursor: pointer;
	}

	.option:hover:where(:not(:disabled)),
	.mine {
		border-color: var(--accent);
	}

	.option:disabled {
		cursor: default;
	}

	.option svg {
		flex: 0 0 auto;
		width: 1.1rem;
		height: 1.1rem;
		color: var(--accent);
	}

	.text {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.mine .text {
		font-weight: 700;
	}

	.count {
		font-variant-numeric: tabular-nums;
		color: var(--text-muted);
	}

	li .card-meta {
		margin: 0.25rem 0 0 0.6rem;
		overflow-wrap: anywhere;
	}
</style>
