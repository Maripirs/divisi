<script lang="ts">
	import { goto } from '$app/navigation';
	import type { PieceSummary } from '$lib/pieces/types';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';

	interface Props {
		pieces: PieceSummary[];
		/** Unlocalized player link for a piece, when the caller has a better
		 * one than `/piece/{id}` (a clean `/<nickname>/<slug>` URL, see
		 * `$lib/cleanUrls.ts`'s `pieceHref`). */
		hrefFor?: (piece: PieceSummary) => string;
	}

	let { pieces, hrefFor }: Props = $props();

	function openPlayer(piece: PieceSummary) {
		goto(lh(hrefFor ? hrefFor(piece) : `/piece/${piece.id}`));
	}
</script>

<ul class="library-grid">
	{#each pieces as piece (piece.id)}
		<li class="piece-card">
			<div class="piece-info">
				<h2>{piece.title}</h2>
				<p>{piece.composer}</p>
			</div>
			<!-- No separate PDF action here — the player itself has a
			     PDF-vs-score view toggle (Practice Setup > View), so a
			     second PDF entry point on the library card was
			     redundant. -->
			<button
				class="piece-action piece-action--primary"
				onclick={() => openPlayer(piece)}
				aria-label={m.join_open_player()}
			>
				<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
					<path d="M8 5v14l11-7z" />
				</svg>
			</button>
		</li>
	{/each}
</ul>

<style>
	.library-grid {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
		gap: 1rem;
	}

	.piece-card {
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow);
		padding: 1.1rem;
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	.piece-info {
		min-width: 0;
	}

	.piece-info h2 {
		margin: 0;
		overflow-wrap: anywhere;
		font-size: 1.0625rem;
		font-weight: 700;
		line-height: 1.25;
		color: var(--text);
	}

	.piece-info p {
		margin: 0.25rem 0 0;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	/* `.piece-action` (circular icon button) now lives in shell.css. */
</style>
