<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import AppHeader from '$lib/components/AppHeader.svelte';
	import ConfirmButton from '$lib/components/ConfirmButton.svelte';
	import '$lib/styles/shell.css';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import GroupCard from './GroupCard.svelte';
	import HandoverCard from './HandoverCard.svelte';
	import type { GroupRequest, Handover } from './types';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let busy = $state(false);
	// Kept here rather than read off `form`, which the next action replaces:
	// the link can't be shown a second time.
	let handover = $state<Handover | null>(null);

	let groupName = $state('');
	let adminName = $state('');
	let adminEmail = $state('');
	let fromRequest = $state<GroupRequest | null>(null);
	let createForm = $state<HTMLFormElement>();

	const submit: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			busy = false;
			if (result.type === 'success' && result.data?.handover) handover = result.data.handover as Handover;
			await update();
		};
	};

	const submitCreate: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			busy = false;
			await update({ reset: false });
			if (result.type !== 'success') return;
			handover = result.data?.handover as Handover;
			clearCreate();
		};
	};

	async function approve(request: GroupRequest) {
		fromRequest = request;
		groupName = request.group_name;
		adminName = request.requester_name;
		adminEmail = request.email;
		await tick();
		createForm?.scrollIntoView({ block: 'center' });
		createForm?.querySelector<HTMLInputElement>('input[name="name"]')?.focus({ preventScroll: true });
	}

	function clearCreate() {
		fromRequest = null;
		groupName = adminName = adminEmail = '';
	}

	function errorFor(target: string): string | null {
		return form && 'error' in form && form.target === target ? (form.error ?? null) : null;
	}

	const day = (iso: string) => new Date(iso).toLocaleDateString(getLocale(), { dateStyle: 'medium' });
</script>

<main class="shell">
	<AppHeader title={m.admin_title()} />

	{#if handover}
		<HandoverCard {handover} ondone={() => (handover = null)} />
	{/if}
	{#if form && 'deleted' in form && form.deleted}
		<p class="success" role="status">{m.admin_deleted({ name: form.deleted })}</p>
	{/if}

	<div class="card-grid">
		<section class="card">
			<h2 class="card-eyebrow">{m.admin_requests({ count: data.requests.length })}</h2>
			{#each data.requests as request (request.id)}
				<div class="request">
					<p class="card-title">{request.group_name}</p>
					<p class="card-meta">{request.requester_name} · {request.email}</p>
					<p class="card-meta">{m.admin_request_received({ date: day(request.created_at) })}</p>
					{#if request.note}<p class="card-note">{request.note}</p>{/if}
					{#if errorFor(request.id)}<p class="error" role="alert">{errorFor(request.id)}</p>{/if}
					<div class="btn-row">
						<ConfirmButton>
							{#snippet trigger(start)}
								<button type="button" class="btn btn-primary" onclick={() => approve(request)}>{m.admin_approve()}</button>
								<button type="button" class="btn" onclick={start}>{m.admin_dismiss()}</button>
							{/snippet}
							{#snippet confirm(cancel)}
								<button type="button" class="btn" onclick={cancel}>{m.action_cancel()}</button>
								<form method="POST" action="?/dismiss" use:enhance={submit}>
									<input type="hidden" name="requestId" value={request.id} />
									<button type="submit" class="btn btn-danger" disabled={busy}>{m.admin_dismiss_confirm()}</button>
								</form>
							{/snippet}
						</ConfirmButton>
					</div>
				</div>
			{:else}
				<p class="card-meta">{m.admin_requests_empty()}</p>
			{/each}
		</section>

		<form class="card" method="POST" action="?/create" bind:this={createForm} use:enhance={submitCreate}>
			<h2 class="card-eyebrow">{m.admin_create_title()}</h2>
			{#if fromRequest}
				<input type="hidden" name="requestId" value={fromRequest.id} />
				<p class="card-meta">
					{m.admin_create_from_request({ name: fromRequest.requester_name })}
					<button type="button" class="text-link" onclick={clearCreate}>{m.admin_create_clear()}</button>
				</p>
			{/if}
			<label class="field">
				<span>{m.group_request_group_name()}</span>
				<input type="text" name="name" bind:value={groupName} required maxlength="120" autocomplete="off" />
			</label>
			<label class="field">
				<span>{m.admin_admin_name()}</span>
				<input type="text" name="adminName" bind:value={adminName} required maxlength="120" autocomplete="off" />
			</label>
			<label class="field">
				<span>{m.admin_admin_email()}</span>
				<input type="email" name="adminEmail" bind:value={adminEmail} required maxlength="254" autocomplete="off" />
			</label>
			<p class="card-meta">{m.admin_create_note()}</p>
			{#if errorFor('create')}<p class="error" role="alert">{errorFor('create')}</p>{/if}
			<button
				class="btn btn-primary btn-block"
				type="submit"
				disabled={busy || !groupName.trim() || !adminName.trim() || !adminEmail.trim()}
			>
				{busy ? m.admin_working() : m.admin_create()}
			</button>
		</form>
	</div>

	<h2 class="card-eyebrow">{m.admin_groups({ count: data.groups.length })}</h2>
	<div class="card-grid">
		{#each data.groups as group (group.id)}
			<GroupCard {group} {busy} {submit} error={errorFor(group.id)} />
		{:else}
			<p class="card-meta">{m.admin_groups_empty()}</p>
		{/each}
	</div>
</main>

<style>
	.request {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		padding-bottom: 0.9rem;
		border-bottom: 1px solid var(--border);
		overflow-wrap: anywhere;
	}

	.request:last-child {
		padding-bottom: 0;
		border-bottom: none;
	}

	.request .btn-row {
		margin-top: 0.4rem;
	}
</style>
