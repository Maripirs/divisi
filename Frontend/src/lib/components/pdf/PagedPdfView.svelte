<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
	import type { Block } from '$lib/perform/paging';
	import { m } from '$lib/paraglide/messages';
	import { openPdf } from './openPdf';
	import PdfMarkupLayer from './PdfMarkupLayer.svelte';
	import type { PdfMarkupController } from './pdfMarkup.svelte';

	/**
	 * A PDF laid out for page turns: whole pages in the parent's scroller, each
	 * fitted to the screen (or to its width, when a whole page would come out
	 * too small to read). Drawn at the screen's full resolution, and only near
	 * what is showing: an iPad gives a page's canvases a fixed amount of
	 * memory, and a long score at full resolution runs out of it.
	 */
	let {
		pdfUrl,
		viewWidth,
		viewHeight,
		scrollTop,
		zoom = 1,
		markup,
		onBlocks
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
	} = $props();

	/** Below this share of the width, a whole page is too small to sing from. */
	const MIN_WHOLE_PAGE = 0.7;
	/** iOS refuses canvases with more pixels than this. */
	const MAX_CANVAS_PIXELS = 16_000_000;
	/** How much to keep drawn above and below, in screens. */
	const MARGIN = 1.6;

	let task: PDFDocumentLoadingTask | undefined;
	let doc = $state.raw<PDFDocumentProxy | null>(null);
	/** Height / width of each page. */
	let aspects = $state.raw<number[]>([]);
	let failed = $state(false);
	let attempt = $state(0);
	const canvases: (HTMLCanvasElement | undefined)[] = $state([]);

	$effect(() => {
		attempt;
		const url = pdfUrl;
		let stale = false;
		doc = null;
		aspects = [];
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

	const running = new Map<number, RenderTask>();
	/** The width each canvas is drawn for. */
	const drawn = new Map<number, number>();
	let busy = false;
	let destroyed = false;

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
		void draw();
	});

	async function draw(): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			for (;;) {
				const pdf = doc;
				if (!pdf || destroyed) return;
				const pages = wanted();
				for (const [i] of drawn) {
					const canvas = canvases[i];
					if (pages.includes(i) || !canvas) continue;
					// Zero size gives the memory back at once.
					canvas.width = canvas.height = 0;
					drawn.delete(i);
				}
				const next = pages.find((i) => canvases[i] && drawn.get(i) !== layout[i].width);
				if (next === undefined) return;
				await drawPage(pdf, next);
			}
		} finally {
			busy = false;
		}
	}

	async function drawPage(pdf: PDFDocumentProxy, i: number): Promise<void> {
		const { width } = layout[i];
		// Before the first await, so a page that can't be drawn isn't retried
		// for ever.
		drawn.set(i, width);
		try {
			const page = await pdf.getPage(i + 1);
			const cssScale = width / page.getViewport({ scale: 1 }).width;
			const wantedRatio = window.devicePixelRatio || 1;
			const ratio = Math.min(wantedRatio, Math.sqrt(MAX_CANVAS_PIXELS / (width * width * aspects[i])));
			const viewport = page.getViewport({ scale: cssScale * ratio });
			// Drawn aside and copied over when done: a page being redrawn for a
			// new size keeps showing the old picture until then.
			const buffer = document.createElement('canvas');
			buffer.width = Math.floor(viewport.width);
			buffer.height = Math.floor(viewport.height);
			const task = page.render({ canvas: buffer, viewport });
			running.set(i, task);
			await task.promise;
			const canvas = canvases[i];
			if (canvas && drawn.get(i) === width) {
				canvas.width = buffer.width;
				canvas.height = buffer.height;
				canvas.getContext('2d')?.drawImage(buffer, 0, 0);
			}
			buffer.width = buffer.height = 0;
		} catch (error) {
			if ((error as { name?: string })?.name !== 'RenderingCancelledException') console.warn('PDF page failed', error);
		} finally {
			running.delete(i);
		}
	}

	onDestroy(() => {
		destroyed = true;
		for (const render of running.values()) render.cancel();
	});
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
				<canvas bind:this={canvases[i]}></canvas>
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
