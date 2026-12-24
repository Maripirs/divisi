<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import { authHref } from '$lib/authLinks';
	import type { NicknameGateData } from '$lib/cleanUrls';

	/** The whole page at a group's clean URL (`/sfcc`, `/sfcc/carpool`,
	 * `/sfcc/der-abend`) for a visitor without access yet (see
	 * `$lib/server/nicknameGate.ts`). A group with a guest password gets the
	 * same password prompt as `GroupGuestGate.svelte`; one without gets only
	 * its name and "ask your director for the join link", never a way in,
	 * since a nickname is far easier to guess than a join code.
	 *
	 * The password form is a plain `method="POST"` form, deliberately not
	 * `use:enhance`: success is a redirect that must be a full page load
	 * (see `unlockNicknameGate`), and a wrong password just re-renders this
	 * page with `unlockError` set. */
	let {
		gate,
		unlockError
	}: { gate: NicknameGateData; unlockError: 'wrong' | 'throttled' | 'no_guest_access' | 'server' | null } = $props();

	// No `gate` at all: a client-side navigation that used a `reroute`
	// answer the browser cached before this visitor logged in or unlocked
	// (SvelteKit keeps those for the whole session). The server rerouted
	// the data request afresh, to the group page or player, so this route
	// was handed that page's data instead. A full load of the same URL asks
	// `reroute` again server-side and lands on the real page with the clean
	// URL intact. A full load always renders the gate with its own data, so
	// this can't loop.
	const staleReroute = $derived(!gate);
	onMount(() => {
		if (staleReroute) location.reload();
	});

	let submitting = $state(false);
	const loginHref = $derived(lh(authHref('login', page.url.pathname + page.url.search)));
</script>

<main class="gate-shell">
	{#if !staleReroute}
		<div class="status-card">
			{#if gate.passwordRequired}
				<p>{m.group_password_gate_title({ group: gate.groupName })}</p>
				<p class="status-detail-text">{m.group_password_gate_body()}</p>
				<form class="gate-form" method="POST" action="?/unlock" onsubmit={() => (submitting = true)}>
					<input
						type="password"
						name="password"
						placeholder={m.login_password()}
						aria-label={m.login_password()}
						required
						autocomplete="current-password"
					/>
					{#if unlockError}
						<p class="status-note status-note--error">
							{unlockError === 'wrong'
								? m.join_password_wrong()
								: unlockError === 'throttled'
									? m.nickname_gate_throttled()
									: unlockError === 'no_guest_access'
										? m.nickname_gate_ask_director()
										: m.errors_could_not_reach_server()}
						</p>
					{/if}
					<button class="gate-submit" type="submit" disabled={submitting}>
						{m.group_password_gate_submit()}
					</button>
				</form>
				{#if !gate.loggedIn}
					<a class="text-link" href={loginHref}>{m.group_password_gate_login()}</a>
				{/if}
			{:else}
				<p class="gate-title">{gate.groupName}</p>
				<p class="status-detail-text">
					{gate.loggedIn ? m.nickname_gate_not_member() : m.nickname_gate_ask_director()}
				</p>
				{#if !gate.loggedIn}
					<a class="text-link" href={loginHref}>{m.nickname_gate_login()}</a>
				{/if}
			{/if}
		</div>
	{/if}
</main>

<style>
	/* Same card as `GroupGuestGate.svelte` (itself copied from the piece
	   page's gate), so every "this belongs to a group" gate looks alike. */
	.gate-shell {
		min-height: 100vh;
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding: 1.5rem;
		background: var(--bg);
	}

	.status-card {
		max-width: 520px;
		width: 100%;
		margin: 2.5rem auto 0;
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow);
		padding: 2.5rem 1.5rem;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.75rem;
		color: var(--text-muted);
		text-align: center;
	}

	.gate-title {
		color: var(--text);
		font-weight: 650;
	}

	.status-detail-text {
		font-size: 0.8125rem;
	}

	.status-note {
		margin: 0.5rem 0 0;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	.status-note--error {
		color: var(--danger);
	}

	.gate-form {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		width: 100%;
		max-width: 260px;
	}

	.gate-form input {
		width: 100%;
		padding: 0.5rem 0.625rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface);
		color: var(--text);
		font-size: 0.875rem;
	}

	.gate-submit {
		width: 100%;
		padding: 0.5rem 0.75rem;
		border: none;
		border-radius: var(--radius-md);
		background: var(--accent);
		color: var(--accent-contrast);
		font-size: 0.875rem;
		font-weight: 650;
		cursor: pointer;
	}

	.gate-submit:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.text-link {
		border: none;
		background: none;
		color: var(--accent);
		font-size: 0.8125rem;
		font-weight: 650;
		cursor: pointer;
		padding: 0;
	}
</style>
