<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import ConfirmButton from '$lib/components/ConfirmButton.svelte';
	import Disclosure from '$lib/components/Disclosure.svelte';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import type { AdminGroup } from './types';

	let {
		group,
		error,
		busy,
		submit
	}: {
		group: AdminGroup;
		error: string | null;
		busy: boolean;
		/** The page's shared `use:enhance` callback. */
		submit: SubmitFunction;
	} = $props();

	let email = $state('');
	let name = $state('');
	let confirmName = $state('');
	let created = $derived(new Date(group.created_at).toLocaleDateString(getLocale(), { dateStyle: 'medium' }));
</script>

{#snippet ids(userId?: string)}
	<input type="hidden" name="groupId" value={group.id} />
	<input type="hidden" name="groupName" value={group.name} />
	{#if userId}<input type="hidden" name="userId" value={userId} />{/if}
{/snippet}

<section class="card" aria-labelledby="group-{group.id}">
	<h3 class="card-title" id="group-{group.id}">{group.name}</h3>
	<p class="card-meta">
		{group.nickname ? `/${group.nickname}` : m.admin_no_nickname()} · {m.admin_members({ count: group.member_count })} ·
		{m.admin_created_on({ date: created })}
	</p>
	<p class="card-meta">
		{#if group.admins.length > 0}
			{m.admin_admins()}: {group.admins.map((a) => a.name).join(', ')}
		{:else}
			{m.admin_no_admins()}
		{/if}
	</p>
	{#if error}<p class="error" role="alert">{error}</p>{/if}

	<Disclosure>
		{#snippet summary()}{m.admin_manage()}{/snippet}
		<div class="manage">
			{#each group.admins as admin (admin.user_id)}
				<div class="admin">
					<p class="admin-name">{admin.name}</p>
					<p class="card-meta">{admin.email}</p>
					{#if admin.unclaimed}<p class="card-meta">{m.admin_unclaimed()}</p>{/if}
					<div class="actions">
						{#if admin.unclaimed}
							<form method="POST" action="?/newLink" use:enhance={submit}>
								{@render ids(admin.user_id)}
								<input type="hidden" name="name" value={admin.name} />
								<input type="hidden" name="email" value={admin.email} />
								<button type="submit" class="text-link" disabled={busy}>{m.admin_new_link()}</button>
							</form>
						{/if}
						<form method="POST" action="?/demote" use:enhance={submit}>
							{@render ids(admin.user_id)}
							<button type="submit" class="text-link" disabled={busy}>{m.admin_make_member()}</button>
						</form>
						<ConfirmButton>
							{#snippet trigger(start)}
								<button type="button" class="text-link text-link--danger" onclick={start}>{m.admin_remove()}</button>
							{/snippet}
							{#snippet confirm(cancel)}
								<button type="button" class="text-link" onclick={cancel}>{m.action_cancel()}</button>
								<form method="POST" action="?/remove" use:enhance={submit}>
									{@render ids(admin.user_id)}
									<button type="submit" class="text-link text-link--danger" disabled={busy}>
										{m.admin_remove_confirm()}
									</button>
								</form>
							{/snippet}
						</ConfirmButton>
					</div>
				</div>
			{/each}

			<form method="POST" action="?/addAdmin" class="stack" use:enhance={submit}>
				{@render ids()}
				<p class="card-eyebrow">{m.admin_add_admin()}</p>
				<label class="field">
					<span>{m.login_email()}</span>
					<input type="email" name="email" bind:value={email} required maxlength="254" autocomplete="off" />
				</label>
				<label class="field">
					<span>{m.admin_name_if_new()}</span>
					<input type="text" name="name" bind:value={name} maxlength="120" autocomplete="off" />
				</label>
				<button type="submit" class="btn" disabled={busy || !email.trim()}>{m.admin_add_admin()}</button>
			</form>

			<div class="stack danger">
				<ConfirmButton>
					{#snippet trigger(start)}
						<button
							type="button"
							class="btn btn-danger"
							onclick={() => {
								confirmName = '';
								start();
							}}
						>
							{m.admin_delete_group()}
						</button>
					{/snippet}
					{#snippet confirm(cancel)}
						<form method="POST" action="?/deleteGroup" class="stack" use:enhance={submit}>
							{@render ids()}
							<p class="card-meta">{m.admin_delete_warning()}</p>
							<label class="field">
								<span>{m.admin_delete_type_name({ name: group.name })}</span>
								<input type="text" name="confirmName" bind:value={confirmName} required autocomplete="off" />
							</label>
							<div class="btn-row">
								<button type="button" class="btn" onclick={cancel}>{m.action_cancel()}</button>
								<button type="submit" class="btn btn-danger" disabled={busy || confirmName !== group.name}>
									{busy ? m.admin_working() : m.admin_delete_confirm()}
								</button>
							</div>
						</form>
					{/snippet}
				</ConfirmButton>
			</div>
		</div>
	</Disclosure>
</section>

<style>
	.manage,
	.stack {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}

	.manage {
		gap: 1rem;
	}

	.admin,
	.danger {
		padding-bottom: 0.75rem;
		border-bottom: 1px solid var(--border);
	}

	.danger {
		padding: 0.75rem 0 0;
		border-top: 1px solid var(--border);
		border-bottom: none;
	}

	.admin-name {
		margin: 0;
		font-weight: 600;
	}

	.admin-name,
	.card-title,
	.card-meta {
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1rem;
		margin-top: 0.4rem;
	}
</style>
