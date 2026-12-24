<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import '$lib/styles/shell.css';
	import { lh } from '$lib/i18n';
	import { savedSetLists, type SavedSetList } from '$lib/offline/setLists';
	import { m } from '$lib/paraglide/messages';

	// Where the service worker sends any page it can't show offline.
	let saved = $state<SavedSetList[] | null>(null);
	onMount(async () => (saved = await savedSetLists(page.data.user?.id)));
</script>

<svelte:head><title>{m.perform_saved_title()}</title></svelte:head>

<main class="shell">
	<h1>{m.perform_saved_title()}</h1>
	{#if saved?.length === 0}
		<p class="empty">{m.perform_saved_none()}</p>
	{/if}
	{#each saved ?? [] as { setList, groupName } (setList.id)}
		<!-- A plain page load, which the service worker can answer. -->
		<a class="card" href={lh(`/perform/${setList.id}`)} data-sveltekit-reload>
			<span class="card-title">{setList.name}</span>
			<span class="card-meta">{groupName}</span>
		</a>
	{/each}
	<a class="text-link" href={lh('/home')}>{m.perform_home()}</a>
</main>

<style>
	main {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 2rem 1.25rem;
	}

	h1 {
		margin: 0;
		font-size: 1.25rem;
	}

	a.card {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		color: inherit;
		text-decoration: none;
	}
</style>
