<script lang="ts">
	import { tick } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import CarpoolGuestNamePrompt from '$lib/components/CarpoolGuestNamePrompt.svelte';
	import CarpoolSaveRequiredNotice from '$lib/components/CarpoolSaveRequiredNotice.svelte';
	import GuestNameMatches, { type NameMatch } from '$lib/components/GuestNameMatches.svelte';
	import { ensureLocalId, localProfile, needsName, setDisplayName } from '$lib/localProfile';
	import { m } from '$lib/paraglide/messages';
	import type { CustomPageOut, PageBlockOut } from '$lib/server/backendTypes';
	import {
		latestBlock,
		rememberBlock,
		sendAnswer,
		type AnswerChange,
		type AnswerTarget,
		type BlockAnswers,
		type BlockResponses
	} from './answers';
	import { BLOCK_TYPES } from './registry';

	/** One block, by its registry entry. Nothing for an unknown type. Also
	 * everything around answering that is the same for every type: sending,
	 * a guest's name, and what to say when it doesn't work. */
	let {
		block,
		page,
		target = null,
		admin = false
	}: { block: PageBlockOut; page: CustomPageOut; target?: AnswerTarget | null; admin?: boolean } = $props();

	const type = $derived(BLOCK_TYPES.get(block.type));
	// Replaced by what the Backend sends back after an answer.
	let current = $derived(latestBlock(block));

	let root = $state<HTMLElement>();
	let sending = false;
	let problem = $state<'full' | 'gone' | 'server' | 'save-required' | null>(null);
	/** A guest's first answer, waiting for a name, then maybe for "is this
	 * you?". */
	let waiting = $state.raw<{ change: AnswerChange; from: Element | null; matches?: NameMatch[] } | null>(null);
	let name = $state('');

	const responses = $derived((current.responses ?? {}) as Partial<BlockResponses>);
	const answers = $derived<BlockAnswers>({
		counts: responses.counts ?? {},
		mine: responses.mine ?? {},
		people: responses.people ?? {},
		admin,
		canAnswer: target !== null,
		answer: (itemId, value) => void start({ action: 'answer', itemId, value }),
		withdraw: (itemId) => void start({ action: 'withdraw', itemId }),
		remove: (responseId) => void start({ action: 'remove', responseId })
	});

	async function start(change: AnswerChange) {
		if (!target || sending || waiting) return;
		if (target.guestCode && change.action === 'answer' && needsName($localProfile)) {
			problem = null;
			name = '';
			waiting = { change, from: document.activeElement };
			await tick();
			root?.querySelector<HTMLElement>('.who input')?.focus();
			return;
		}
		await send(change);
	}

	async function useName() {
		if (!target?.guestCode || !waiting || sending) return;
		setDisplayName(name);
		sending = true;
		let matches: NameMatch[] = [];
		try {
			const res = await fetch(`/join/${target.guestCode}/name-matches?name=${encodeURIComponent(name.trim())}`);
			const body = (await res.json()) as { ok: true; matches: NameMatch[] } | { ok: false };
			if (body.ok) matches = body.matches;
		} catch {
			// Worst case they start as someone new, as without this check.
		}
		sending = false;
		if (!waiting) return;
		if (matches.length === 0) return finishWaiting(true);
		waiting = { ...waiting, matches };
		await tick();
		root?.querySelector<HTMLElement>('.who button')?.focus();
	}

	async function finishWaiting(goOn: boolean, claimUserId?: string) {
		if (!waiting) return;
		const { change, from } = waiting;
		waiting = null;
		await tick();
		if (from instanceof HTMLElement) from.focus();
		if (goOn) await send(change, claimUserId);
	}

	async function send(change: AnswerChange, claimUserId?: string) {
		if (!target) return;
		sending = true;
		problem = null;
		const identity = target.guestCode
			? { localId: ensureLocalId(), displayName: $localProfile.displayName, claimUserId }
			: {};
		const result = await sendAnswer(target.url, { ...change, ...identity, pageId: page.id, blockId: block.id });
		sending = false;
		if ('block' in result) {
			rememberBlock(block, result.block);
			current = result.block;
		}
		// The row went, and the button that was pressed with it.
		if (change.action === 'remove') root?.focus({ preventScroll: true });
		if (!result.ok) {
			problem = result.error;
			if (result.error === 'gone') await invalidateAll();
		}
	}
</script>

{#if type}
	<div class="block" tabindex="-1" bind:this={root}>
		<type.View config={current.config} groupId={page.group_id} blockId={block.id} {answers} />
		{#if waiting}
			<div class="who">
				{#if waiting.matches}
					<GuestNameMatches
						name={name.trim()}
						matches={waiting.matches}
						onConfirm={(userId) => void finishWaiting(true, userId)}
						onDecline={() => void finishWaiting(true)}
					/>
				{:else}
					<CarpoolGuestNamePrompt
						value={name}
						confirmLabel={m.blocks_answer_continue()}
						onInput={(value) => (name = value)}
						onCancel={() => void finishWaiting(false)}
						onConfirm={() => void useName()}
					/>
				{/if}
			</div>
		{/if}
		<div aria-live="assertive">
			{#if problem === 'save-required'}
				<CarpoolSaveRequiredNotice text={m.blocks_save_required()} />
			{:else if problem}
				<p class="error">
					{problem === 'full'
						? m.blocks_answer_full()
						: problem === 'gone'
							? m.blocks_answer_gone()
							: m.errors_could_not_reach_server()}
				</p>
			{/if}
		</div>
	</div>
{/if}

<style>
	.block {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.block:focus {
		outline: none;
	}

	.block > [aria-live]:empty {
		display: none;
	}

	.who {
		padding: 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-2);
	}
</style>
