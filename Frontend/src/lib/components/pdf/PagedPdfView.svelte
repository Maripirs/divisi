<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
	import type { Block } from '$lib/perform/paging';
	import { m } from '$lib/paraglide/messages';
	import { openPdf } from './openPdf';
	import { createPageDrawer } from './pageDrawer';
	import PdfMarkupLayer from './PdfMarkupLayer.svelte';
	import type { PdfMarkupController } from './pdfMarkup.svelte';

	/**
	 * A PDF laid out for page turns: whole pages in the parent's scroller, each
	 * fitted to the screen (or to its width, when a whole page would come out
	 * too small to read). Only the pages near the screen are drawn, see
	 * `createPageDrawer`.
	 */
	let {
		pdfUrl,
		viewWidth,
		viewHeight,
		scrollTop,
		zoom = 1,
		markup,
		onBlocks,
		failed = $bindable(false)
	}: {
		pdfUrl: string;
		/** The scroller's visible size and position. */
		viewWidth: number;
		viewHeight: number;
		scrollTop: number;
		/** On top of the fitted size. */
		zoom?: number;
		markup: PdfMarkupController;
		/** Where the pages are, whenever that changes. */
		onBlocks: (blocks: Block[]) => void;
		/** Whether the PDF could not be loaded. */
		failed?: boolean;
	} = $props();

	/** Below this share of the width, a whole page is too small to sing from. */
	const MIN_WHOLE_PAGE = 0.7;
	/** How much to keep drawn above and below, in screens. */
	const MARGIN = 1.6;

	let task: PDFDocumentLoadingTask | undefined;
	let doc = $state.raw<PDFDocumentProxy | null>(null);
	/** Height / width of each page. */
	let aspects = $state.raw<number[]>([]);
	let attempt = $state(0);
	const canvases: (HTMLCanvasElement | undefined)[] = $state([]);

	$effect(() => {
		attempt;
		const url = pdfUrl;
		let stale = false;
		doc = null;
		aspects = [];
		drawer.reset();
		failed = false;
		void (async () => {
			try {
				const opened = await openPdf(url, { whole: true });
				if (stale) return void opened.destroy();
				task = opened;
				const loaded = await opened.promise;
				const sizes: number[] = [];
				for (let i = 1; i <= loaded.numPages; i++) {
					const { width, height } = (await loaded.getPage(i)).getViewport({ scale: 1 });
					sizes.push(height / width);
				}
				if (stale) return;
				aspects = sizes;
				doc = loaded;
			} catch {
				if (!stale) failed = true;
			}
		})();
		return () => {
			stale = true;
			void task?.destroy();
			task = undefined;
		};
	});

	const layout = $derived.by(() => {
		if (viewWidth <= 0 || viewHeight <= 0) return [];
		let top = 0;
		return aspects.map((aspect) => {
			const whole = Math.min(viewWidth, viewHeight / aspect);
			const width = Math.floor((whole >= viewWidth * MIN_WHOLE_PAGE ? whole : viewWidth) * zoom);
			const height = Math.floor(width * aspect);
			// A page shorter than the screen gets the screen to itself, so a turn
			// never shows the top of the next one early.
			const slot = Math.max(height, viewHeight);
			const page = { top, slot, width, height };
			top += slot;
			return page;
		});
	});

	$effect(() => {
		if (doc) onBlocks(layout.map(({ top, slot }, key) => ({ top, bottom: top + slot, key })));
	});

	// --- Drawing the pages near the screen ---

	const drawer = createPageDrawer({
		doc: () => doc,
		canvas: (i) => canvases[i],
		width: (i) => layout[i]?.width ?? 0,
		wanted
	});

	function wanted(): number[] {
		const from = scrollTop - viewHeight * MARGIN;
		const to = scrollTop + viewHeight * (1 + MARGIN);
		const near = layout.flatMap((page, i) => (page.top < to && page.top + page.slot > from ? [i] : []));
		// What is on screen first, then what comes next.
		const rank = (i: number) => {
			const { top, slot } = layout[i];
			if (top + slot <= scrollTop) return scrollTop - top;
			return Math.max(0, top - scrollTop) / 2;
		};
		return near.sort((a, b) => rank(a) - rank(b));
	}

	$effect(() => {
		doc;
		layout;
		scrollTop;
		canvases.length;
		void drawer.draw();
	});

	onDestroy(() => drawer.destroy());
</script>

{#if failed}
	<div class="status">
		<p>{m.pdf_load_error()}</p>
		<button type="button" class="btn btn-outline" onclick={() => attempt++}>{m.piece_retry()}</button>
	</div>
{:else if !doc}
	<p class="status">{m.pdf_loading()}</p>
{:else}
	{#each layout as page, i (i)}
		<div class="slot" style:height="{page.slot}px" style:min-width="{page.width}px">
			<div class="page" style:width="{page.width}px" style:height="{page.height}px">
				<canvas width="0" height="0" bind:this={canvases[i]}></canvas>
				<PdfMarkupLayer pageIndex={i} viewHeight={aspects[i]} {markup} canMarkup={true} />
			</div>
		</div>
	{/each}
{/if}

<style>
	.slot {
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.page {
		position: relative;
		flex: none;
		/* Paper, before it is drawn. */
		background: #fff;
	}

	canvas {
		display: block;
		width: 100%;
		height: 100%;
	}

	.status {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1rem;
		padding: 30vh 1.5rem 0;
		text-align: center;
		color: var(--text-muted);
	}
</style>
