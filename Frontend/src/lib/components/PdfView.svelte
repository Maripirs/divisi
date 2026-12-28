<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	// Type-only import. See EngineScoreView.svelte's matching comment on why
	// notation-engine (and here, pdf.js) is loaded with a dynamic `import()`
	// inside `onMount` rather than a static top-level one: both are
	// DOM/worker-dependent packages
	// SvelteKit's SSR can't statically import, and this route already
	// disables SSR (`+page.ts`) for exactly this reason.
	import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
	import { openPdf } from '$lib/components/pdf/openPdf';
	import { createPageDrawer } from '$lib/components/pdf/pageDrawer';
	import PdfMarkupLayer from '$lib/components/pdf/PdfMarkupLayer.svelte';
	import PdfMarkupPanel from '$lib/components/pdf/PdfMarkupPanel.svelte';
	import { createPdfMarkupController } from '$lib/components/pdf/pdfMarkup.svelte';
	import type { MarkupMark } from '$lib/api/pieceMarkup';
	import { clampZoom, MIN_ZOOM, MAX_ZOOM, ZOOM_STEP } from '$lib/actions/pinchZoom';
	import { cropPageArtwork } from '$lib/media/nowPlayingArtwork';
	import { m } from '$lib/paraglide/messages';

	/**
	 * Renders a PDF with our own +/- zoom controls instead of an `<iframe>` —
	 * mobile Safari's iframe-embedded PDF viewer turned out to be a
	 * stripped-down build with no toolbar and no pinch-zoom at all, a platform
	 * limitation no CSS/JS from outside the iframe can fix. Rendering via
	 * pdf.js onto canvases gives identical zoom behavior on every platform,
	 * matching the score view's own zoom controls.
	 *
	 * Deliberately no two-finger pinch-to-zoom here (the score view has it):
	 * re-rendering every page through pdf.js on each gesture frame left the
	 * canvases resizing and blanking mid-pinch, which read as the page
	 * distorting. A two-finger gesture just pans/scrolls the pane natively
	 * (`touch-action: pan-x pan-y`); zoom is the +/- buttons only.
	 *
	 * When `canMarkup` is on, also renders a piaScore-style markup layer on
	 * top of each page: pen strokes, stamps, and text annotations. Two
	 * independent layers show additively per the `showMineMarkup` /
	 * `showDirectorMarkup` toggles: the caller's own personal marks and, on a
	 * group-owned piece, the shared director layer (see
	 * `$lib/api/pieceMarkup.ts`). Points are stored as fractions of the page's
	 * own rendered *width* (not a 0-1-per-axis square), so a stroke's
	 * thickness reads the same in both directions and a mark stays correctly
	 * placed across zoom levels without any conversion.
	 */
	let {
		pdfUrl,
		zoom = $bindable(1),
		active = true,
		pieceId,
		canMarkup = false,
		currentUserId,
		isOwningGroupAdmin = false,
		showMineMarkup = $bindable(false),
		showDirectorMarkup = $bindable(false),
		audioSourceIsReference = false,
		getReferencePositionMs = () => null,
		canPlaceCue = () => false,
		onCueTap = () => {},
		cueLoader = () => null,
		pageCount = $bindable(0),
		ready = $bindable(false),
		onManualScroll
	}: {
		pdfUrl: string;
		zoom?: number;
		/** Whether this view is the one currently shown (vs. sitting behind a
		 * `display: none` sibling pane, per the parent route's "both panes
		 * stay mounted" comment). A `ResizeObserver` never delivers an entry
		 * for a target with no box while hidden, so if this loads while the
		 * PDF pane isn't the active tab, `container.clientWidth` is 0 and
		 * `computeBaseScaleAndRender` bails out — nothing else would ever
		 * retry it once the tab is switched. Re-checking on the `false` ->
		 * `true` transition covers that case. */
		active?: boolean;
		/** The real Backend piece id marks are stored against — `undefined`
		 * for a bundled fixture PDF (no real `Piece` row to key marks to). */
		pieceId?: string;
		/** Whether markup is available *at all* — the parent gates this on
		 * "logged in + a real Backend piece", same condition
		 * `piece/[id]/+page.svelte` already used for the score annotation
		 * feature. Doesn't by itself show the toolbar/marks; see the markup
		 * controller's own `annotationMode` (F12) for the on/off within that. */
		canMarkup?: boolean;
		currentUserId?: string;
		/** Whether the caller is an admin of this piece's owning group — gates
		 * the "Drawing into: Director markup" draw target and whether
		 * group-layer marks are interactive. Always false for a personal piece,
		 * a non-admin member, or a guest. */
		isOwningGroupAdmin?: boolean;
		/** The two independent, session-local visibility toggles, both default
		 * off and additive. Bindable so the host page drives them from its own
		 * UI (the piece route's Practice Setup drawer) instead of a control
		 * floating on the PDF. */
		showMineMarkup?: boolean;
		showDirectorMarkup?: boolean;
		/** F22: whether the bottom bar's audio source is the reference
		 * recording. Cues only render (and the cue tool only appears) then. */
		audioSourceIsReference?: boolean;
		/** F22: the reference recording's current playhead in ms (or `null`
		 * before its player exists), captured when a cue is dropped. */
		getReferencePositionMs?: () => number | null;
		/** F22: whether the cue tool may be used right now (piece has a
		 * reference recording and it is the selected audio source). */
		canPlaceCue?: () => boolean;
		/** F22: tapping an existing cue asks the host (which owns the reference
		 * player) to seek there and play. */
		onCueTap?: (timeMs: number) => void;
		/** F22: returns a loader for the group-layer cue glyphs when they should
		 * show for this piece (a real group piece with a reference recording,
		 * member or guest), or `null` otherwise (fixture / no reference
		 * recording). Cues render for every viewer whenever the audio source is
		 * the reference recording, independent of the `showDirectorMarkup`
		 * toggle and of `canMarkup`. */
		cueLoader?: () => (() => Promise<MarkupMark[]>) | null;
		/** How many pages the loaded PDF has (0 until it loads). Bindable so
		 * a host can pair it with `scrollToPage`: the review page follows the
		 * editor's selection with them. Read only, from outside. */
		pageCount?: number;
		/** True once the loaded PDF's pages are laid out, so `scrollToPage`
		 * can move to one; false again while a new PDF loads. Read only. */
		ready?: boolean;
		/** The reader scrolled the pages themselves (wheel, touch, a mouse
		 * drag), as opposed to a `scrollToPage`. */
		onManualScroll?: () => void;
	} = $props();

	let container: HTMLDivElement;
	let canvasRefs: HTMLCanvasElement[] = $state([]);
	let doc = $state.raw<PDFDocumentProxy | null>(null);
	// `getDocument()` returns this *loading task*, distinct from the
	// `PDFDocumentProxy` its `.promise` resolves to — `.destroy()` (for
	// cleanup) only exists on the task, not the resolved proxy.
	let loadingTask: PDFDocumentLoadingTask | undefined;
	// The scale that makes one PDF point fill the container's width at
	// zoom=1, recomputed on load and on container resize: fit the width,
	// then zoom from there.
	let baseScale = $state(1);
	/** Whether `baseScale` comes from a real width yet. */
	let fitted = $state(false);
	let loadedUrl: string | undefined;
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let loadToken = 0;
	/** Each page's own size, in PDF points. Page 1's stands in for a page
	 * whose size isn't known yet. */
	let pageSizes = $state.raw<{ width: number; height: number }[]>([]);
	/** `height / width` of each page: what lets the markup overlay's `viewBox`
	 * exactly match the page's true shape (see the component doc comment above
	 * for the point-space). Read by the markup controller through its
	 * `aspectFor` dep. */
	const pageAspects = $derived(pageSizes.map(({ width, height }) => height / width));

	// Resolves once page 1 has rendered at least once — `getArtworkDataUrl`
	// (below) awaits this so a caller asking for lock-screen artwork right
	// after mount doesn't just see an empty canvas; it waits for real
	// content instead. Re-created per `load()` call (below) so a later PDF
	// swap doesn't resolve instantly off page 1's *previous* render.
	let resolveFirstPageRendered: () => void;
	let firstPageRendered = new Promise<void>((resolve) => {
		resolveFirstPageRendered = resolve;
	});

	// --- Markup (freehand drawing) ---
	// The whole markup editor (tools, stamps, text overlay, eraser, undo, API
	// sync) lives in `createPdfMarkupController` + `PdfMarkupLayer` +
	// `PdfMarkupPanel` (round-2 cleanup step 5). pdf.js keeps the canvases and
	// `pageAspects`; the controller reads a page's canvas/aspect through the
	// getter deps below.
	const markup = createPdfMarkupController({
		pieceId: () => pieceId,
		canMarkup: () => canMarkup,
		currentUserId: () => currentUserId,
		getShowMine: () => showMineMarkup,
		setShowMine: (value) => (showMineMarkup = value),
		getShowDirector: () => showDirectorMarkup,
		setShowDirector: (value) => (showDirectorMarkup = value),
		isOwningGroupAdmin: () => isOwningGroupAdmin,
		aspectFor: (pageIndex) => pageAspects[pageIndex] ?? 1.4142,
		getReferencePositionMs: () => getReferencePositionMs(),
		canPlaceCue: () => canPlaceCue() && !!pieceId,
		audioSourceIsReference: () => audioSourceIsReference,
		onCueTap: (timeMs) => onCueTap(timeMs),
		cueLoader: () => cueLoader()
	});

	// Load marks for the current `(pieceId, showMine, showDirector)`, and
	// disarm the editor / reset the draw target when the layers go dark or
	// the admin flag drops. Kept here as `$effect`s (rather than inside the
	// factory) so rune-effect lifecycle stays in the component, matching
	// step 4.
	$effect(() => {
		markup.syncMarksForVisibility();
	});
	$effect(() => {
		markup.syncCues();
	});
	$effect(() => {
		markup.syncAnnotationModeWithVisibility();
	});

	onMount(() => {
		const resizeObserver = new ResizeObserver(() => {
			if (doc && !loading) fitWidth(doc);
		});
		resizeObserver.observe(container);
		return () => {
			resizeObserver.disconnect();
		};
	});

	onDestroy(() => {
		void loadingTask?.destroy();
	});

	$effect(() => {
		const url = pdfUrl;
		if (url === loadedUrl) return;
		loadedUrl = url;
		void load(url);
	});

	async function load(url: string): Promise<void> {
		loading = true;
		loadError = null;
		firstPageRendered = new Promise((resolve) => {
			resolveFirstPageRendered = resolve;
		});
		const token = ++loadToken;
		const previousTask = loadingTask;
		try {
			const task = await openPdf(url);
			if (token !== loadToken) {
				void task.destroy();
				return;
			}
			loadingTask = task;
			const loaded = await task.promise;
			if (token !== loadToken) {
				void task.destroy();
				return;
			}
			void previousTask?.destroy();
			const first = (await loaded.getPage(1)).getViewport({ scale: 1 });
			if (token !== loadToken) {
				void task.destroy();
				return;
			}
			drawer.reset();
			doc = loaded;
			pageSizes = Array.from({ length: loaded.numPages }, () => ({ width: first.width, height: first.height }));
			pageCount = loaded.numPages;
			canvasRefs = [];
			// The canvases only mount once `loading` is false, so that has to
			// flip before anything can be measured or drawn.
			loading = false;
			await tick();
			fitWidth(loaded);
			await measurePages(loaded);
		} catch (e) {
			if (token !== loadToken) return;
			loadError = String(e);
			loading = false;
			// Nothing will ever render page 1 for this load — unblock any
			// `getArtworkDataUrl()` caller waiting on it instead of leaving it
			// hanging forever.
			resolveFirstPageRendered();
		}
	}

	// On a plain navigation the PDF fetch is slow enough that by the time it
	// resolves, the page's own layout has long since settled — masking a
	// race where `container.clientWidth` is still 0 right after mount. A
	// reload can be fast enough (PDF served from cache) to actually hit that
	// window, especially when this pane is the persisted default and so is
	// already `active` at first render — no hidden->visible transition ever
	// happens for the `active`-prop effect below to catch, and the
	// `ResizeObserver`'s one guaranteed initial callback fires at mount
	// (before `doc` exists) with nothing left to retry it once the real
	// size does show up, since the size never actually changes again after
	// that. Retrying a few frames instead of bailing once covers it either
	// way. `attempt` bounds it (~0.5s) rather than risking a runaway loop if
	// the container is genuinely, persistently zero-width.
	function fitWidth(pdf: PDFDocumentProxy, attempt = 0): void {
		if (!container?.clientWidth) {
			if (attempt >= 30) return;
			requestAnimationFrame(() => {
				if (doc === pdf) fitWidth(pdf, attempt + 1);
			});
			return;
		}
		baseScale = container.clientWidth / pageSizes[0].width;
		fitted = true;
	}

	/** The pages' real sizes, for a PDF whose pages aren't all alike. */
	async function measurePages(pdf: PDFDocumentProxy): Promise<void> {
		const sizes: { width: number; height: number }[] = [];
		for (let i = 1; i <= pdf.numPages; i++) {
			const { width, height } = (await pdf.getPage(i)).getViewport({ scale: 1 });
			if (doc !== pdf) return;
			sizes.push({ width, height });
		}
		pageSizes = sizes;
	}

	$effect(() => {
		ready = !loading && !loadError && fitted && pageCount > 0;
	});

	/** Scroll a 1-based page to the top of the pane: the review page's
	 * editor calls this so the scan beside the score shows the page of the
	 * selected bar. Only this view's own scroller moves (`scrollIntoView`
	 * would also scroll whatever holds it). Returns whether it scrolled:
	 * `false` (and a no-op) until the pages are laid out (`ready`) and that
	 * page's canvas has mounted. */
	export function scrollToPage(pageNumber: number): boolean {
		const canvas = canvasRefs[pageNumber - 1];
		if (!canvas || !container || !ready) return false;
		const top = canvas.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
		container.scrollTo({ top: Math.max(0, top - 8), behavior: 'smooth' });
		return true;
	}

	/** For Now Playing lock-screen artwork: a cropped segment of page 1,
	 * once it's actually rendered. This pane stays mounted (just hidden)
	 * behind the player view, so a caller may ask for this well before the
	 * PDF pane is ever switched to — awaiting `firstPageRendered` covers
	 * that instead of the caller needing its own polling/retry logic. */
	export async function getArtworkDataUrl(): Promise<string | undefined> {
		await firstPageRendered;
		const canvas = canvasRefs[0];
		return canvas ? cropPageArtwork(canvas) : undefined;
	}

	/** How much to keep drawn above and below what is showing, in screens. */
	const MARGIN = 1.5;

	function widthOf(index: number): number {
		return Math.floor((pageSizes[index]?.width ?? 0) * baseScale * zoom);
	}

	/** Page 1 always (lock-screen artwork is cut from it), then the pages near
	 * the screen, nearest first. */
	function wantedPages(): number[] {
		if (!fitted || !container?.clientWidth) return drawnPages;
		const view = container.getBoundingClientRect();
		const near = canvasRefs
			.map((canvas, index) => {
				const page = canvas?.getBoundingClientRect();
				return { index, away: page ? Math.max(view.top - page.bottom, page.top - view.bottom, 0) : Infinity };
			})
			.filter(({ away }) => away <= view.height * MARGIN)
			.sort((a, b) => a.away - b.away)
			.map(({ index }) => index);
		drawnPages = near.includes(0) ? near : [...near, 0];
		return drawnPages;
	}
	/** The last answer, which stands while the pane is hidden and has no size. */
	let drawnPages: number[] = [];

	const drawer = createPageDrawer({
		doc: () => doc,
		canvas: (index) => canvasRefs[index],
		width: widthOf,
		wanted: wantedPages,
		onDrawn: (index) => {
			if (index === 0) resolveFirstPageRendered();
		}
	});
	onDestroy(() => drawer.destroy());

	// After the canvases have taken their new size, which says what is near.
	$effect(() => {
		doc;
		pageSizes;
		baseScale;
		zoom;
		fitted;
		if (!loading) void tick().then(() => drawer.draw());
	});

	// See the `active` prop doc above: retry the layout-dependent
	// computation on the `false` -> `true` transition, since a load that
	// finished while this pane was hidden never got a real width to work
	// with. `wasActive` is plain (not `$state`) bookkeeping, not something
	// this effect should itself re-run on.
	// svelte-ignore state_referenced_locally
	let wasActive = active;
	$effect(() => {
		const isActive = active;
		if (isActive && !wasActive && doc && !loading) {
			fitWidth(doc);
			void drawer.draw();
		}
		wasActive = isActive;
	});

	function zoomBy(delta: number): void {
		zoom = clampZoom(zoom + delta);
	}

	function resetZoom(): void {
		zoom = 1;
	}

	// --- Click-drag panning (mouse) ---
	// Grab-and-drag to move around the page, the way a desktop PDF viewer
	// works — most useful when zoomed in past the container. Mouse only:
	// touch already pans/scrolls natively (`touch-action: pan-x pan-y`, one
	// finger or two), and a finger-drag that also scrolled here would fight
	// that. Skipped while a markup tool is armed (the overlay
	// owns that drag, to draw) and when the press lands on a control or an
	// editable mark.
	let panning = $state(false);
	let panOrigin = { x: 0, y: 0, left: 0, top: 0 };

	function handlePanPointerDown(event: PointerEvent): void {
		if (event.pointerType !== 'mouse' || event.button !== 0) return;
		if (markup.annotationMode && markup.tool !== null) return;
		if ((event.target as Element | null)?.closest('button, input, .text-editor, .text-mark--editable')) {
			return;
		}
		const overflowsX = container.scrollWidth > container.clientWidth;
		const overflowsY = container.scrollHeight > container.clientHeight;
		if (!overflowsX && !overflowsY) return;
		panning = true;
		panOrigin = {
			x: event.clientX,
			y: event.clientY,
			left: container.scrollLeft,
			top: container.scrollTop
		};
		container.setPointerCapture(event.pointerId);
		event.preventDefault();
	}

	function handlePanPointerMove(event: PointerEvent): void {
		if (!panning) return;
		onManualScroll?.();
		container.scrollLeft = panOrigin.left - (event.clientX - panOrigin.x);
		container.scrollTop = panOrigin.top - (event.clientY - panOrigin.y);
	}

	function endPan(event: PointerEvent): void {
		if (!panning) return;
		panning = false;
		if (container.hasPointerCapture(event.pointerId)) {
			container.releasePointerCapture(event.pointerId);
		}
	}
</script>

<div class="pdf-view">
	<!-- Scroll region; the pointer handlers add mouse click-drag panning as a
	     progressive enhancement over the native scroll, no role needed. -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="pdf-container"
		class:panning
		bind:this={container}
		onscroll={() => void drawer.draw()}
		onwheel={() => onManualScroll?.()}
		ontouchmove={() => onManualScroll?.()}
		onpointerdown={handlePanPointerDown}
		onpointermove={handlePanPointerMove}
		onpointerup={endPan}
		onpointercancel={endPan}
	>
		{#if loading}
			<div class="status-card">
				<div class="spinner" aria-hidden="true"></div>
				<p>{m.pdf_loading()}</p>
			</div>
		{:else if loadError}
			<div class="status-card status-card--error">
				<p>{m.pdf_load_error()}</p>
				<p class="status-detail">{loadError}</p>
			</div>
		{:else}
			{#each Array.from({ length: pageCount }) as _, i (i)}
				<div class="pdf-page">
					<div
						class="page-inner"
						style:width="{widthOf(i)}px"
						style:height="{Math.floor(widthOf(i) * (pageAspects[i] ?? 1.4142))}px"
					>
						<canvas width="0" height="0" bind:this={canvasRefs[i]}></canvas>
						<PdfMarkupLayer
							pageIndex={i}
							viewHeight={pageAspects[i] ?? 1.4142}
							{markup}
							{canMarkup}
						/>
					</div>
				</div>
			{/each}
		{/if}
	</div>

	<div class="zoom-controls">
		<button onclick={() => zoomBy(-ZOOM_STEP)} disabled={zoom <= MIN_ZOOM} aria-label={m.zoom_out()}>−</button>
		<button onclick={resetZoom} class="zoom-level">{Math.round(zoom * 100)}%</button>
		<button onclick={() => zoomBy(ZOOM_STEP)} disabled={zoom >= MAX_ZOOM} aria-label={m.zoom_in()}>+</button>
	</div>

	{#if canMarkup}
		<PdfMarkupPanel {markup} />
	{/if}
</div>

<style>
	.pdf-view {
		position: relative;
		height: 100%;
	}

	.pdf-container {
		height: 100%;
		overflow: auto;
		background: var(--score-page, var(--surface-2));
		touch-action: pan-x pan-y;
		cursor: grab;
	}

	.pdf-container.panning {
		cursor: grabbing;
		user-select: none;
	}

	.pdf-page {
		/* `width: max-content` (floored by `min-width: 100%`) rather than a
		   plain block div: at 100% width it'd never grow past the container
		   even once the zoomed canvas inside it does, so `.pdf-container`'s
		   `overflow: auto` would never see any horizontal overflow to
		   actually scroll through. */
		width: max-content;
		min-width: 100%;
		margin: 0 auto;
		display: flex;
		justify-content: center;
		padding: 0.5rem 0;
	}

	/* Sized from outside: the canvas and its markup overlay both fill it, and
	   the canvas itself holds as many pixels as the screen can show. */
	.page-inner {
		position: relative;
		flex: none;
		background: #fff;
		box-shadow: var(--shadow);
	}

	.page-inner > canvas {
		display: block;
		width: 100%;
		height: 100%;
	}

	.status-card {
		max-width: 520px;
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

	.status-card--error {
		color: var(--danger);
	}

	.status-detail {
		font-size: 0.8125rem;
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		word-break: break-word;
	}

	.spinner {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		border: 3px solid var(--surface-2);
		border-top-color: var(--accent);
		animation: spin 0.8s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.zoom-controls {
		position: absolute;
		right: 0.75rem;
		bottom: 0.75rem;
		display: flex;
		gap: 2px;
		padding: 3px;
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius-full);
		box-shadow: var(--shadow);
	}

	.zoom-controls button {
		min-width: 2.125rem;
		border: none;
		background: transparent;
		color: var(--text);
		padding: 0.4rem 0.6rem;
		border-radius: var(--radius-full);
		font-size: 0.875rem;
		font-weight: 700;
		cursor: pointer;
	}

	.zoom-controls button:hover:not(:disabled) {
		background: var(--surface-2);
	}

	.zoom-controls button:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.zoom-level {
		font-variant-numeric: tabular-nums;
		font-weight: 600;
	}
</style>
