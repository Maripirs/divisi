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
	import { micPitchTracker } from '$lib/practice/pitchTracker';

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
	let initialPart = $state<string | null>(null);
	let destroyed = false;

	const code = page.url.searchParams.get('code');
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
			made.setTempo(baseTempo);
			// Start on the part they practise on the piece page.
			const stored = loadPersistedSettings(found.piece.id);
			initialPart = stored.subPart ?? stored.voicePart ?? get(playerDefaults).voicePart;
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
		{initialPart}
		createTracker={() => micPitchTracker()}
		onBack={() => void goto(pieceHref)}
	/>
{:else}
	<main>
		<p role={status === 'loading' || status === 'waking' ? 'status' : 'alert'}>
			{#if status === 'waking'}{m.piece_backend_waking()}
			{:else if status === 'notFound'}{m.piece_not_found()}
			{:else if status === 'noMusic'}{m.sing_no_music()}
			{:else if status === 'error'}{m.piece_load_error()}
			{:else}{m.piece_loading_score()}{/if}
		</p>
		{#if status === 'error'}<button type="button" onclick={() => void load()}>{m.piece_retry()}</button>{/if}
		<a href={pieceHref}>{m.sing_back()}</a>
	</main>
{/if}

<style>
	main {
		min-height: 100dvh;
		display: grid;
		place-content: center;
		justify-items: center;
		gap: 1rem;
		padding: 1.5rem;
		text-align: center;
		background: #1d1147;
		color: #f3efe4;
	}

	p {
		margin: 0;
	}

	a {
		color: inherit;
	}

	button {
		min-height: 44px;
		padding: 0 1.25rem;
		border: 0;
		border-radius: 22px;
		background: #3ff0b0;
		color: #10231f;
		font: inherit;
		font-weight: 700;
		cursor: pointer;
	}
</style>
