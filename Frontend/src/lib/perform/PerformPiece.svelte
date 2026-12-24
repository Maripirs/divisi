<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import AdaptiveScoreView from '$lib/components/AdaptiveScoreView.svelte';
	import EngineScoreView from '$lib/components/EngineScoreView.svelte';
	import ScoreView from '$lib/components/ScoreView.svelte';
	import PagedPdfView from '$lib/components/pdf/PagedPdfView.svelte';
	import PdfMarkupPanel from '$lib/components/pdf/PdfMarkupPanel.svelte';
	import { createPdfMarkupController } from '$lib/components/pdf/pdfMarkup.svelte';
	import { systemRanges, type ScoreGeometry } from '$lib/components/score/scoreGeometry';
	import { createScoreMarkup } from '$lib/components/score/scoreMarkup.svelte';
	import type { ScoreRenderer } from '$lib/components/score/scoreRenderer';
	import { convertVisualParts } from '$lib/midi/musicXmlConverter';
	import type { MixPart, ParsedMIDI, VisualState } from '$lib/midi/types';
	import { buildAdaptiveStaffSections, type StaffLayoutSection } from '$lib/musicxml/adaptiveStaffLayout';
	import { m } from '$lib/paraglide/messages';
	import { parseMusicBytes } from '$lib/pieces/parseMusicBytes';
	import { loadPersistedSettings } from '$lib/player/persistence';
	import { playerDefaults } from '$lib/playerDefaults';
	import type { SetListItemOut } from '$lib/server/backendTypes';
	import { highlightedMutedInk, resolvedTheme } from '$lib/theme';
	import {
		nextStop,
		pageStops,
		placeAt,
		previousStop,
		stopFor,
		stopIndex,
		type Block,
		type Place
	} from './paging';
	import { pieceFileUrl } from './files';
	import { staffStatesFor } from './scoreSetup';
	import type { PerformSurface } from './prefs';

	/**
	 * One piece of the set list, filling the screen: its PDF or its engraved
	 * score, with the singer's markup, turned page by page. The neighbours of
	 * the piece being sung are mounted too, hidden, so stepping to them is
	 * instant; `active` tells which one is showing.
	 */
	let {
		item,
		surface,
		zoom,
		active,
		startAtEnd = false,
		userId,
		isAdmin,
		showDirector = $bindable(false),
		renderer,
		panel,
		onReady,
		onPosition
	}: {
		item: SetListItemOut;
		surface: PerformSurface;
		zoom: number;
		active: boolean;
		/** Open on the last page: this is the piece before the current one. */
		startAtEnd?: boolean;
		userId: string;
		isAdmin: boolean;
		showDirector?: boolean;
		renderer: ScoreRenderer;
		/** Whether to offer the drawing tools. */
		panel: boolean;
		/** First laid out, so the neighbours may start loading. */
		onReady?: () => void;
		/** Zeros while its pages aren't known yet. */
		onPosition?: (page: number, pages: number) => void;
	} = $props();

	// The parent keys this component by item: it never changes piece.
	// svelte-ignore state_referenced_locally
	const { piece_id: pieceId } = item;

	let scroller: HTMLDivElement;
	let content: HTMLDivElement;
	let viewWidth = $state(0);
	let viewHeight = $state(0);
	let scrollTop = $state(0);

	// --- Pages ---

	let blocks = $state.raw<Block[]>([]);
	const stops = $derived(pageStops(blocks, viewHeight));
	// The last page may be shorter than the screen, and still has to be able
	// to start at its top.
	const contentHeight = $derived(blocks.length > 0 ? blocks[blocks.length - 1].bottom : 0);
	const tail = $derived(stops.length > 0 ? Math.max(0, stops[stops.length - 1] + viewHeight - contentHeight) : 0);
	/** Where the singer is, surviving reflows. `null` until first shown, and
	 * `'end'` when that should be the last page. */
	// svelte-ignore state_referenced_locally
	let place: Place | 'end' | null = startAtEnd ? 'end' : null;
	let ready = false;
	/** The content's height when `blocks` were taken from it. */
	let measuredHeight = 0;

	function setBlocks(next: Block[]): void {
		if (next.length === 0) return;
		blocks = next;
		measuredHeight = content.offsetHeight;
	}

	// The layout or the screen changed: show the same music again.
	$effect(() => {
		const [currentBlocks, currentStops] = [blocks, stops];
		if (currentStops.length === 0) return;
		void tick().then(() => {
			if (!scroller) return;
			goTo(
				place === 'end'
					? currentStops[currentStops.length - 1]
					: place
						? stopFor(currentBlocks, currentStops, place)
						: currentStops[0]
			);
			if (!ready) {
				ready = true;
				onReady?.();
			}
		});
	});

	$effect(() => {
		if (active) onPosition?.(stops.length > 0 ? stopIndex(stops, scrollTop) + 1 : 0, stops.length);
	});

	function goTo(top: number): void {
		scroller.scrollTop = top;
		scrollTop = scroller.scrollTop;
	}

	function handleScroll(): void {
		// The browser scrolls too, when the screen turns or the score is taken
		// down to be engraved again: that is not the singer moving.
		if (scroller.clientHeight !== viewHeight || content.offsetHeight !== measuredHeight) return;
		if (scroller.scrollTop === scrollTop) return;
		scrollTop = scroller.scrollTop;
		place = placeAt(blocks, scrollTop);
	}

	function turnTo(stop: number | null): boolean {
		if (stop === null) return false;
		goTo(stop);
		place = placeAt(blocks, stop);
		return true;
	}

	/** Still on its way: an impatient tap must not skip the whole piece. One
	 * that failed to load can be stepped over. */
	function loading(): boolean {
		return stops.length === 0 && !(surface === 'pdf' ? pdfFailed : failed);
	}

	/** Turns the page. False at the end of the piece. */
	export function next(): boolean {
		return loading() || turnTo(nextStop(stops, scrollTop));
	}

	export function previous(): boolean {
		return loading() || turnTo(previousStop(stops, scrollTop));
	}

	export function toStart(): void {
		if (!turnTo(stops[0] ?? null)) place = null;
	}

	export function toEnd(): void {
		place = 'end';
		turnTo(stops[stops.length - 1] ?? null);
	}

	/** Whether sideways dragging scrolls this page rather than turning it. */
	export function scrollsSideways(): boolean {
		return [scroller, ...scroller.querySelectorAll<HTMLElement>('.score-container')].some(
			(element) => element.scrollWidth > element.clientWidth + 1
		);
	}

	// Switching between PDF and score starts over: they share no positions.
	let shownSurface: PerformSurface | undefined;
	$effect(() => {
		if (shownSurface !== undefined && shownSurface !== surface) {
			untrack(() => {
				blocks = [];
				place = null;
				geometries.clear();
				if (scoreMarkup.controller.annotationMode) scoreMarkup.controller.toggleAnnotationMode();
				if (pdfMarkup.annotationMode) pdfMarkup.toggleAnnotationMode();
			});
		}
		shownSurface = surface;
	});

	// --- The score ---

	let parsed = $state.raw<ParsedMIDI | null>(null);
	let failed = $state(false);
	let pdfFailed = $state(false);
	let destroyed = false;
	onDestroy(() => (destroyed = true));

	async function loadScore(): Promise<void> {
		failed = false;
		try {
			const response = await fetch(pieceFileUrl(item, 'file'));
			if (!response.ok) throw new Error(String(response.status));
			const music = parseMusicBytes(new Uint8Array(await response.arrayBuffer()));
			if (!destroyed) parsed = music;
		} catch {
			if (!destroyed) failed = true;
		}
	}

	$effect(() => {
		if (surface === 'score' && untrack(() => !parsed)) void loadScore();
	});

	type Rendered = {
		xml: string;
		staffStates: VisualState[];
		staffKeys: MixPart[][];
		sections: StaffLayoutSection[] | null;
	};
	const stored = loadPersistedSettings(pieceId);
	const rendered = $derived.by((): Rendered | null => {
		if (!parsed) return null;
		const states = staffStatesFor(parsed, stored, get(playerDefaults));
		const muted = highlightedMutedInk($resolvedTheme);
		const { xml, staffVisualStates, staffKeys } = convertVisualParts(parsed, states, muted);
		let sections: StaffLayoutSection[] | null = null;
		try {
			sections = buildAdaptiveStaffSections(parsed, states, muted);
		} catch {
			// Same fallback as the player: the ordinary single score.
		}
		return { xml, staffStates: staffVisualStates, staffKeys, sections };
	});

	/** Latest layout per section. */
	const geometries = new Map<number, ScoreGeometry>();

	function handleLayout(section: number, geometry: ScoreGeometry): void {
		geometries.set(section, geometry);
		// The section's own box may still be moving (the ones above it growing).
		void tick().then(measureScore);
	}

	function measureScore(): void {
		if (destroyed || surface !== 'score' || !rendered) return;
		const sections = rendered.sections;
		const layers = content.querySelectorAll<HTMLElement>('.score-markup');
		if (layers.length < (sections?.length ?? 1)) return;
		const origin = content.getBoundingClientRect().top;
		setBlocks(
			[...layers].flatMap((layer, index) => {
				const geometry = geometries.get(index);
				if (!geometry) return [];
				const offset = layer.getBoundingClientRect().top - origin;
				const firstMeasure = (sections?.[index].firstMeasure ?? 1) - 1;
				return systemRanges(geometry).map((range) => ({
					top: offset + range.top,
					bottom: offset + range.bottom,
					key: firstMeasure + range.firstMeasure
				}));
			})
		);
	}

	// --- Drawing ---

	let showMine = $state(true);
	const markupDeps = {
		pieceId: () => pieceId,
		canMarkup: () => true,
		currentUserId: () => userId,
		getShowMine: () => showMine,
		setShowMine: (value: boolean) => (showMine = value),
		getShowDirector: () => showDirector,
		setShowDirector: (value: boolean) => (showDirector = value),
		isOwningGroupAdmin: () => isAdmin
	};
	const scoreMarkup = createScoreMarkup(markupDeps);
	const pdfMarkup = createPdfMarkupController({
		...markupDeps,
		aspectFor: () => 1.4142,
		getReferencePositionMs: () => null,
		canPlaceCue: () => false,
		audioSourceIsReference: () => false,
		onCueTap: () => {},
		cueLoader: () => null
	});
	$effect(() => pdfMarkup.syncMarksForVisibility());
	$effect(() => pdfMarkup.syncAnnotationModeWithVisibility());
	const markup = $derived(surface === 'pdf' ? pdfMarkup : scoreMarkup.controller);

	/** Whether taps and swipes belong to the drawing tools right now. */
	export function isDrawing(): boolean {
		return markup.annotationMode;
	}

	$effect(() => {
		if (!active && untrack(() => markup.annotationMode)) untrack(() => markup.toggleAnnotationMode());
	});
</script>

<div class="piece" class:hidden={!active} inert={!active}>
	<div
		class="scroller"
		bind:this={scroller}
		bind:clientWidth={viewWidth}
		bind:clientHeight={viewHeight}
		onscroll={handleScroll}
	>
		<div class="content" bind:this={content}>
			{#if surface === 'pdf'}
				<PagedPdfView
					pdfUrl={pieceFileUrl(item, 'pdf')}
					{viewWidth}
					{viewHeight}
					{scrollTop}
					{zoom}
					markup={pdfMarkup}
					onBlocks={setBlocks}
					bind:failed={pdfFailed}
				/>
			{:else if failed}
				<div class="status">
					<p>{m.piece_load_error()}</p>
					<button type="button" class="btn btn-outline" onclick={loadScore}>{m.piece_retry()}</button>
				</div>
			{:else if !rendered}
				<p class="status">{m.piece_loading_score()}</p>
			{:else if rendered.sections}
				<AdaptiveScoreView
					sections={rendered.sections}
					{zoom}
					{renderer}
					scoreTheme={$resolvedTheme}
					positionWholeNotes={0}
					cursorVisible={false}
					showZoomControls={false}
					markup={scoreMarkup}
					onLayout={handleLayout}
				/>
			{:else}
				{@const View = renderer === 'engine' ? EngineScoreView : ScoreView}
				<View
					xml={rendered.xml}
					staffVisualStates={rendered.staffStates}
					{zoom}
					scoreTheme={$resolvedTheme}
					positionWholeNotes={0}
					cursorActive={false}
					showZoomControls={false}
					markup={{ markup: scoreMarkup, section: 0, firstMeasure: 0, staffKeys: rendered.staffKeys }}
					onLayout={(geometry) => handleLayout(0, geometry)}
				/>
			{/if}
		</div>
		<div style:height="{tail}px"></div>
	</div>
	{#if active && (panel || markup.annotationMode)}
		<PdfMarkupPanel {markup} />
	{/if}
</div>

<style>
	.piece {
		position: absolute;
		inset: 0;
	}

	/* Not `display: none`: a hidden neighbour has to be laid out to be ready. */
	.hidden {
		visibility: hidden;
	}

	.scroller {
		height: 100%;
		overflow: auto;
		overscroll-behavior: contain;
		scrollbar-width: none;
		background: var(--score-page, var(--surface));
	}

	.scroller::-webkit-scrollbar {
		display: none;
	}

	.content {
		position: relative;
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
