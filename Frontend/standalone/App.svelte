<script lang="ts">
	import SingGame from '$lib/components/SingGame.svelte';
	import type { ParsedMIDI } from '$lib/midi/types';
	import { micPitchTracker } from '$lib/practice/pitchTracker';
	import { demoVoice } from './demoVoice';
	import { SimplePlayer } from './simplePlayer';

	let { parsed }: { parsed: ParsedMIDI } = $props();

	let demo = $state(location.hash === '#demo');
	// The demo voice only knows the soprano line, so that is the one on offer.
	const soprano = $derived({ ...parsed, parts: parsed.parts.filter((part) => part.base === 'soprano' || part.base === 'accompaniment') });
</script>

{#key demo}
	{@const player = new SimplePlayer(parsed)}
	<SingGame
		pieceId="lacrymosa"
		title={demo ? 'Lacrymosa (demo voice)' : 'Lacrymosa'}
		parsed={demo ? soprano : parsed}
		{player}
		baseTempo={player.baseBPM}
		createTracker={() => (demo ? demoVoice(parsed, player) : micPitchTracker())}
		onBack={demo ? () => (demo = false) : undefined}
		{micHelp}
		listeningLabel={demo ? 'Demo voice, not you' : undefined}
	/>
{/key}

{#snippet micHelp()}
	<p role="alert">
		No microphone here. Open this page in Safari or Chrome (the Claude app cannot use it) and allow the microphone, or
		<button type="button" onclick={() => (demo = true)}>watch a demo voice</button>.
	</p>
{/snippet}

<style>
	p {
		margin: 0;
		color: #ff7a8a;
	}
	button {
		padding: 0;
		border: 0;
		background: none;
		color: #f3efe4;
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
