<script lang="ts">
	import type { Snippet } from 'svelte';
	import IconButton from './IconButton.svelte';

	// A right-hand slide-in drawer over the page: backdrop, title with a
	// close button, then a body of sections in one rhythm (the same gap and
	// a hairline above each). Settings and the piece page's Practice Setup.
	// `status` sits sticky between the header and the body; `busy` dims the
	// body and makes it `inert` (Practice Setup while the score redraws).
	let {
		title,
		closeLabel,
		onclose,
		layer = 20,
		busy = false,
		status,
		children
	}: {
		title: string;
		closeLabel: string;
		onclose: () => void;
		/** z-index of the backdrop; the drawer sits one above it. */
		layer?: number;
		busy?: boolean;
		status?: Snippet;
		children: Snippet;
	} = $props();
</script>

<button class="menu-backdrop" style:z-index={layer} onclick={onclose} aria-label={closeLabel}></button>
<aside class="menu-drawer" style:z-index={layer + 1} aria-label={title}>
	<header class="drawer-header">
		<h2>{title}</h2>
		<IconButton label={closeLabel} onclick={onclose} tinted>
			<svg viewBox="0 0 24 24" aria-hidden="true">
				<path d="M18 6 6 18M6 6l12 12" />
			</svg>
		</IconButton>
	</header>

	{@render status?.()}

	<div class="drawer-body" class:drawer-body--busy={busy} inert={busy}>
		{@render children()}
	</div>
</aside>

<style>
	.menu-backdrop {
		position: fixed;
		inset: 0;
		border: none;
		background: rgba(10, 10, 20, 0.35);
		cursor: default;
	}

	.menu-drawer {
		position: fixed;
		top: 0;
		right: 0;
		bottom: 0;
		width: min(360px, 100vw);
		display: flex;
		flex-direction: column;
		gap: 1.25rem;
		overflow-y: auto;
		padding: calc(1rem + env(safe-area-inset-top, 0px)) 1rem calc(1.5rem + env(safe-area-inset-bottom, 0px));
		border-left: 1px solid var(--border);
		background: var(--surface);
		box-shadow: var(--shadow);
		animation: slide-in 0.18s ease-out;
	}

	@keyframes slide-in {
		from {
			transform: translateX(100%);
		}

		to {
			transform: translateX(0);
		}
	}

	.drawer-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	.drawer-header h2 {
		margin: 0;
		color: var(--text);
		font-size: 1.0625rem;
		font-weight: 800;
	}

	.drawer-body {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		transition: opacity 0.15s ease;
	}

	.drawer-body > :global(* + *) {
		padding-top: 1rem;
		border-top: 1px solid var(--border);
	}

	.drawer-body--busy {
		opacity: 0.45;
		/* `inert` already blocks interaction; this is the belt-and-suspenders
		   visual + a guard for anything that ignores `inert`. */
		pointer-events: none;
	}

	@media (prefers-reduced-motion: reduce) {
		.drawer-body {
			transition: none;
		}
	}
</style>
