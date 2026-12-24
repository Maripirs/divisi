<script lang="ts">
	import SingGame from '$lib/components/SingGame.svelte';
	import type { ParsedMIDI } from '$lib/midi/types';
	import { m } from '$lib/paraglide/messages';
	import { setThemeMode, themeMode, type ThemeMode } from '$lib/theme';
	import { createSingAlongTracker } from '$lib/practice/pitchTracker';
	import { audioLog, recordAudio } from './audioLog.svelte';
	import { demoVoice } from './demoVoice';
	import { SimplePlayer } from './simplePlayer';

	let { parsed }: { parsed: ParsedMIDI } = $props();

	let demo = $state(location.hash === '#demo');
	const player = $derived.by(() => {
		void demo;
		return new SimplePlayer(parsed);
	});
	$effect(() => recordAudio(player));
	// The demo voice only knows the soprano line, so that is the one on offer.
	const soprano = $derived({ ...parsed, parts: parsed.parts.filter((part) => part.base === 'soprano' || part.base === 'accompaniment') });
</script>

{#key player}
	<SingGame
		pieceId="lacrymosa"
		title={demo ? 'Lacrymosa (demo voice)' : 'Lacrymosa'}
		parsed={demo ? soprano : parsed}
		{player}
		baseTempo={player.baseBPM}
		createTracker={() => (demo ? demoVoice(parsed, player) : createSingAlongTracker())}
		onBack={demo ? () => (demo = false) : undefined}
		{micHelp}
		{moreSettings}
		listeningLabel={demo ? 'Demo voice, not you' : undefined}
	/>
{/key}

{#snippet micHelp()}
	<p role="alert">
		No microphone here. Open this page in Safari or Chrome (the Claude app cannot use it) and allow the microphone, or
		<button type="button" onclick={() => (demo = true)}>watch a demo voice</button>.
	</p>
{/snippet}

{#snippet moreSettings()}
	<label>
		{m.settings_theme()}
		<select value={$themeMode} onchange={(e) => setThemeMode(e.currentTarget.value as ThemeMode)}>
			<option value="system">{m.settings_theme_system()}</option>
			<option value="light">{m.settings_theme_light()}</option>
			<option value="dark">{m.settings_theme_dark()}</option>
			<option value="classic">{m.settings_theme_classic()}</option>
		</select>
	</label>
	<details>
		<summary>Audio log (test page only)</summary>
		<pre>{audioLog.lines.join('\n')}</pre>
	</details>
{/snippet}

<style>
	p {
		margin: 0;
	}
	button {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		font-weight: 650;
		cursor: pointer;
	}
	label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 0.875rem;
		font-weight: 700;
	}
	details {
		margin-top: 1rem;
		font-size: 0.8125rem;
	}
	pre {
		margin: 0.5rem 0 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 0.6875rem;
	}
	select {
		padding: 0.4rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface);
		color: var(--text);
		font: inherit;
	}
</style>
