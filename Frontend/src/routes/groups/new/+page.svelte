<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { withSubmitting } from '$lib/utils/enhance';
	import AppHeader from '$lib/components/AppHeader.svelte';
	import '$lib/styles/shell.css';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let groupName = $state('');
	let name = $state(untrack(() => data.user?.name ?? ''));
	let email = $state(untrack(() => data.user?.email ?? ''));
	let note = $state('');
	let submitting = $state(false);

	// A cold Backend hands over a nameless stub user first and the real one a
	// moment later: fill in whatever the visitor hasn't typed meanwhile.
	$effect(() => {
		const user = data.user;
		untrack(() => {
			if (user?.name && !name) name = user.name;
			if (user?.email && !email) email = user.email;
		});
	});
</script>

<main class="shell">
	<AppHeader title={m.group_request_title()} homeHref={data.user ? undefined : lh('/')} />
	<div class="content-narrow">
		{#if form?.sent}
			<section class="card" role="status">
				<p class="card-title">{m.group_request_sent_title()}</p>
				<p class="card-meta">{m.group_request_sent_body()}</p>
			</section>
		{:else}
			<form method="POST" class="card" use:enhance={withSubmitting((v) => (submitting = v))}>
				<p class="card-meta">{m.group_request_intro()}</p>
				<label class="field">
					<span>{m.group_request_group_name()}</span>
					<input
						type="text"
						name="groupName"
						bind:value={groupName}
						required
						maxlength="120"
						placeholder={m.group_request_group_placeholder()}
					/>
				</label>
				<label class="field">
					<span>{m.group_request_your_name()}</span>
					<input type="text" name="name" bind:value={name} required maxlength="120" autocomplete="name" />
				</label>
				<label class="field">
					<span>{m.group_request_your_email()}</span>
					<input type="email" name="email" bind:value={email} required maxlength="254" autocomplete="email" />
				</label>
				<label class="field">
					<span>{m.group_request_note()}</span>
					<textarea name="note" bind:value={note} rows="3" maxlength="1000"></textarea>
				</label>
				{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
				<button
					class="btn btn-primary btn-block"
					type="submit"
					disabled={submitting || !groupName.trim() || !name.trim() || !email.trim()}
				>
					{submitting ? m.group_request_sending() : m.group_request_send()}
				</button>
			</form>
		{/if}
	</div>
</main>
