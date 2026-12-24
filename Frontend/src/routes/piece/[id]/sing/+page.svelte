<script lang="ts">
	// The sing game's page: finds the piece the way the piece page does, loads
	// its music and synth, then hands over to `SingGame`.
	import { onDestroy, onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { MAX_TEMPO_BPM, MIN_TEMPO_BPM, MidiPlayer } from '$lib/audio/player';
	import SingGame from '$lib/components/SingGame.svelte';
	import { lh } from '$lib/i18n';
	import type { ParsedMIDI } from '$lib/midi/types';
	import { m } from '$lib/paraglide/messages';
	import { getPiece } from '$lib/pieces/registry';
	import { buildRemotePiece, type RemotePieceMeta } from '$lib/pieces/remotePiece';
	import type { Piece } from '$lib/pieces/types';
	import { loadPersistedSettings } from '$lib/player/persistence';
	import { playerDefaults } from '$lib/playerDefaults';
	import { createSingAlongTracker } from '$lib/practice/pitchTracker';

	let { data }: { data: { id: string } } = $props();

	// A sleeping Backend can take most of a minute to answer: keep asking.
	const WAKE_DEADLINE_MS = 90_000;
	const WAKE_GAP_MS = 2_500;

	type Status = 'loading' | 'waking' | 'notFound' | 'noMusic' | 'error' | 'ready';
	let status = $state<Status>('loading');
	let piece = $state.raw<Piece>();
	let parsed = $state.raw<ParsedMIDI>();
	let player = $state.raw<MidiPlayer>();
	let baseTempo = $state(120);
	let initialTempo = $state<number>();
	let initialPart = $state<string | null>(null);
	let destroyed = false;

	const code = page.url.searchParams.get('code');
	// Pitch mode on the piece page sends the part and place practised there.
	const askedPart = page.url.searchParams.get('part');
	const askedWholes = Number(page.url.searchParams.get('at')) || 0;
	const pieceHref = $derived(lh(`/piece/${encodeURIComponent(data.id)}${code ? `?code=${encodeURIComponent(code)}` : ''}`));

	onMount(() => void load());
	onDestroy(() => {
		destroyed = true;
		player?.destroy();
	});

	async function resolveRemote(): Promise<{ piece: Piece; tempo: number | null } | null> {
		const deadline = Date.now() + WAKE_DEADLINE_MS;
		const url = `/piece/${encodeURIComponent(data.id)}/resolve${code ? `?code=${encodeURIComponent(code)}` : ''}`;
		while (!destroyed) {
			const body = await fetch(url)
				.then((res) => (res.ok ? (res.json() as Promise<{ remote: RemotePieceMeta | null; unreachable: boolean; joinCode?: string }>) : null))
				.catch(() => null);
			if (body?.remote) return { piece: buildRemotePiece(body.remote, code ?? body.joinCode), tempo: body.remote.defaultTempoBpm };
			if (body && !body.unreachable) return null;
			if (Date.now() >= deadline) throw new Error('Backend unreachable');
			status = 'waking';
			await new Promise((resolve) => setTimeout(resolve, WAKE_GAP_MS));
		}
		return null;
	}

	async function load() {
		status = 'loading';
		try {
			const bundled = getPiece(data.id);
			const found = bundled ? { piece: bundled, tempo: null } : await resolveRemote();
			if (destroyed) return;
			if (!found) {
				status = 'notFound';
				return;
			}
			piece = found.piece;
			if (!found.piece.load) {
				status = 'noMusic';
				return;
			}
			status = 'loading';
			const [made, music] = await Promise.all([MidiPlayer.create(), found.piece.load()]);
			if (!destroyed) await made.load(music);
			if (destroyed) {
				made.destroy();
				return;
			}
			const tempo = found.tempo ?? made.baseBPM;
			baseTempo = Math.min(MAX_TEMPO_BPM, Math.max(MIN_TEMPO_BPM, Math.round(tempo)));
			// Start on the part and tempo they practise on the piece page.
			const stored = loadPersistedSettings(found.piece.id);
			initialTempo = stored.tempoBpm;
			initialPart = askedPart ?? stored.subPart ?? stored.voicePart ?? get(playerDefaults).voicePart;
			parsed = music;
			player = made;
			status = 'ready';
		} catch (error) {
			console.error(error);
			if (!destroyed) status = 'error';
		}
	}
</script>

<svelte:head><title>{m.sing_page_title({ title: piece?.title ?? 'Divisi' })}</title></svelte:head>

{#if status === 'ready' && piece && parsed && player}
	<SingGame
		pieceId={piece.id}
		title={piece.title}
		{parsed}
		{player}
		{baseTempo}
		{initialTempo}
		{initialPart}
		initialWholes={askedWholes}
		createTracker={createSingAlongTracker}
		onBack={() => void goto(pieceHref)}
	/>
{:else}
	<main>
		<div class="status-card" class:error={status === 'error' || status === 'notFound'}>
			{#if status === 'loading' || status === 'waking'}<div class="spinner" aria-hidden="true"></div>{/if}
			<p role={status === 'loading' || status === 'waking' ? 'status' : 'alert'}>
				{#if status === 'waking'}{m.piece_backend_waking()}
				{:else if status === 'notFound'}{m.piece_not_found()}
				{:else if status === 'noMusic'}{m.sing_no_music()}
				{:else if status === 'error'}{m.piece_load_error()}
				{:else}{m.piece_loading_score()}{/if}
			</p>
			{#if status === 'error'}<button type="button" onclick={() => void load()}>{m.piece_retry()}</button>{/if}
			<a href={pieceHref}>{m.sing_back()}</a>
		</div>
	</main>
{/if}

<style>
	main {
		min-height: 100dvh;
		padding: 1rem;
		background: var(--bg);
	}

	/* As the piece page's own loading and error card. */
	.status-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.75rem;
		max-width: 520px;
		margin: 2.5rem auto 0;
		padding: 2.5rem 1.5rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface);
		box-shadow: var(--shadow);
		color: var(--text-muted);
		text-align: center;
	}

	.error {
		color: var(--danger);
	}

	p {
		margin: 0;
	}

	a,
	button {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		font-size: 0.8125rem;
		font-weight: 650;
		text-decoration: none;
		cursor: pointer;
	}

	.spinner {
		width: 28px;
		height: 28px;
		border: 3px solid var(--surface-2);
		border-top-color: var(--accent);
		border-radius: 50%;
		animation: spin 0.8s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
