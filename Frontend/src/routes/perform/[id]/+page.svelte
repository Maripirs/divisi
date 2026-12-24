<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { page } from '$app/state';
	import '$lib/styles/shell.css';
	import { lh } from '$lib/i18n';
	import {
		offlineSupported,
		removeSetList,
		savedSetLists,
		saveSetList,
		type SavedSetList,
		type SetListData
	} from '$lib/offline/setLists';
	import { m } from '$lib/paraglide/messages';
	import { performable } from '$lib/perform/files';
	import { keyDirection, swipeDirection, tapZone } from '$lib/perform/paging';
	import PerformPiece from '$lib/perform/PerformPiece.svelte';
	import {
		loadPiecePrefs,
		loadShowDirector,
		savePiecePrefs,
		saveShowDirector,
		type PerformSurface,
		type PiecePrefs
	} from '$lib/perform/prefs';
	import { loadPersistedSettings } from '$lib/player/persistence';
	import type { SetListItemOut } from '$lib/server/backendTypes';
	import type { PageData } from './$types';

	/**
	 * The performance view: a set list's pieces in order, one screen at a time,
	 * with nothing else on it. Tapping the sides, swiping, or a page-turn pedal
	 * moves through the pages and on into the next piece; tapping the middle
	 * shows the controls.
	 */
	let { data }: { data: PageData } = $props();

	type LoadState = 'loading' | 'ready' | 'notFound' | 'loggedOut' | 'unreachable';
	let loadState = $state<LoadState>('loading');
	let setData = $state.raw<SetListData | null>(null);
	let fromDevice = $state(false);

	const items = $derived(setData?.setList.items.filter(performable) ?? []);
	let index = $state(0);
	const current = $derived<SetListItemOut | undefined>(items[index]);
	const title = $derived(setData?.setList.name ?? m.perform_page_title());

	// --- Loading: the Backend, else the copy on this device ---

	/** With a saved copy to show, how long the network gets. Without one, wait
	 * out a Backend that is still waking up. */
	const ANSWER_MS = 5_000;
	const WAKING_MS = 90_000;
	const RETRY_GAP_MS = 2_500;

	async function load(): Promise<void> {
		loadState = 'loading';
		const saved = await savedCopy();
		const giveUp = Date.now() + (saved ? ANSWER_MS : WAKING_MS);
		for (;;) {
			const status = await fetchSet(giveUp - Date.now());
			if (status === 200) {
				if (saved) void refreshSaved();
				return;
			}
			if (status === 404 || status === 403) {
				if (saved) void removeSetList(saved.userId, data.id).catch(() => {});
				loadState = 'notFound';
				return;
			}
			if (saved) {
				setData = saved;
				fromDevice = true;
				loadState = 'ready';
				return;
			}
			if (status === 401) {
				loadState = 'loggedOut';
				return;
			}
			if (!navigator.onLine || Date.now() + RETRY_GAP_MS >= giveUp) {
				loadState = 'unreachable';
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, RETRY_GAP_MS));
		}
	}

	/** The response's status, or 0 for none. */
	async function fetchSet(timeout: number): Promise<number> {
		try {
			const response = await fetch(`/perform/${encodeURIComponent(data.id)}/data`, {
				signal: AbortSignal.timeout(Math.max(1000, timeout))
			});
			if (response.ok) {
				setData = (await response.json()) as SetListData;
				fromDevice = false;
				loadState = 'ready';
			}
			return response.status;
		} catch {
			return 0;
		}
	}

	async function savedCopy(): Promise<SavedSetList | undefined> {
		return (await savedSetLists(page.data.user?.id)).find(({ setList }) => setList.id === data.id);
	}

	// --- Offline copy ---

	let offline = $state<'none' | 'saving' | 'saved' | 'failed'>('none');
	let offlineProgress = $state(0);

	async function saveOffline(): Promise<void> {
		if (!setData || offline === 'saving') return;
		offline = 'saving';
		offlineProgress = 0;
		try {
			await saveSetList(setData, (done) => (offlineProgress = done));
			offline = 'saved';
		} catch {
			offline = 'failed';
		}
	}

	/** Quietly brings the saved copy up to date with what just loaded. */
	async function refreshSaved(): Promise<void> {
		if (setData) await saveSetList(setData).catch(() => {});
	}

	async function removeOffline(): Promise<void> {
		if (!setData) return;
		await removeSetList(setData.userId, data.id).catch(() => {});
		offline = 'none';
	}

	onMount(async () => {
		void load();
		if (await savedCopy()) offline = 'saved';
	});

	// --- How each piece is shown ---

	let prefs = $state<Record<string, PiecePrefs>>({});
	let showDirector = $state(loadShowDirector());
	$effect(() => saveShowDirector(showDirector));

	/** What was picked here before, else how the player last showed it. */
	function surfaceOf(item: SetListItemOut): PerformSurface {
		const picked =
			prefs[item.piece_id]?.surface ??
			loadPiecePrefs(item.piece_id).surface ??
			(loadPersistedSettings(item.piece_id).viewMode === 'player' ? 'score' : 'pdf');
		if (picked === 'pdf') return item.has_pdf ? 'pdf' : 'score';
		return item.has_music ? 'score' : 'pdf';
	}

	function zoomOf(item: SetListItemOut): number {
		const stored = { ...loadPiecePrefs(item.piece_id), ...prefs[item.piece_id] };
		return (surfaceOf(item) === 'pdf' ? stored.pdfZoom : stored.scoreZoom) ?? 1;
	}

	function setPrefs(item: SetListItemOut, change: PiecePrefs): void {
		const next = { ...loadPiecePrefs(item.piece_id), ...prefs[item.piece_id], ...change };
		prefs[item.piece_id] = next;
		savePiecePrefs(item.piece_id, next);
	}

	const MIN_ZOOM = 0.5;
	const MAX_ZOOM = 2;

	function zoomBy(delta: number): void {
		if (!current) return;
		const next = Math.round((zoomOf(current) + delta) * 10) / 10;
		const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
		setPrefs(current, surfaceOf(current) === 'pdf' ? { pdfZoom: zoom } : { scoreZoom: zoom });
	}

	// --- Moving through it ---

	let views = $state<Record<string, PerformPiece | undefined>>({});
	const view = $derived(current && views[current.id]);
	let position = $state({ page: 0, pages: 0 });
	let chrome = $state(true);
	/** The top bar's height while it shows: the music starts below it rather
	 * than under it, and gets the whole screen back when the bar hides. */
	let headerHeight = $state(0);
	let headerShown = $derived(chrome && !view?.isDrawing());
	let listOpen = $state(false);

	// The pieces either side load once the current one is up, so they don't
	// slow it down. Only those: every loaded score costs memory.
	let settled = $state<string | null>(null);
	const mounted = $derived(
		items
			.map((item, i) => ({ item, offset: i - index }))
			.filter(({ item, offset }) => offset === 0 || (Math.abs(offset) === 1 && (settled === current?.id || views[item.id])))
	);

	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	function handleReady(item: SetListItemOut): void {
		clearTimeout(settleTimer);
		settleTimer = setTimeout(() => (settled = current?.id ?? null), item.id === current?.id ? 600 : 0);
	}
	const readyIds = new Set<string>();
	$effect(() => {
		// Stepped to a piece that was already up: its other neighbour is next.
		if (current && readyIds.has(current.id)) handleReady(current);
	});

	async function goToPiece(target: number, at: 'start' | 'end'): Promise<void> {
		if (target < 0 || target >= items.length) return;
		const already = views[items[target].id];
		if (at === 'start') already?.toStart();
		else already?.toEnd();
		openAtEnd = at === 'end' && !already ? items[target].id : null;
		index = target;
		await tick();
	}
	/** Set when stepping back into a piece that wasn't loaded yet. */
	let openAtEnd = $state<string | null>(null);

	/** `keepControls`: the on-screen arrows keep the controls up, since
	 * hiding the very button just pressed reads as being thrown out of the
	 * view. Taps on the music, swipes and pedals still hide them, so the
	 * music gets the screen. */
	function turn(direction: 1 | -1, keepControls = false): void {
		if (!view) return;
		listOpen = false;
		if (!keepControls && !view.isDrawing()) chrome = false;
		if (direction === 1) {
			if (!view.next()) void goToPiece(index + 1, 'start');
		} else if (!view.previous()) void goToPiece(index - 1, 'end');
	}

	function handleKey(event: KeyboardEvent): void {
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const target = event.target as Element | null;
		if (target?.closest('input, textarea, select')) return;
		if (event.key === 'Escape') {
			listOpen = false;
			return;
		}
		// Space and Enter press the button that has the focus.
		if ((event.key === ' ' || event.key === 'Enter') && target?.closest('button, a')) return;
		const direction = keyDirection(event.key, event.shiftKey);
		if (direction === 0) return;
		event.preventDefault();
		// A pedal held down a little long is still one turn.
		if (!event.repeat) turn(direction);
	}

	// Taps and swipes on the music, unless the pen is out.
	let swiped = false;
	let touchStart: { x: number; y: number } | null = null;

	function handleClick(event: MouseEvent): void {
		if (view?.isDrawing() || (event.target as Element).closest('button, a, form')) return;
		// The score has its own idea of a tap (picking a note).
		event.stopPropagation();
		if (swiped) {
			swiped = false;
			return;
		}
		if (listOpen) {
			listOpen = false;
			return;
		}
		const box = (event.currentTarget as Element).getBoundingClientRect();
		const zone = tapZone(event.clientX - box.left, box.width);
		if (zone === 'toggle') chrome = !chrome;
		else turn(zone === 'next' ? 1 : -1);
	}

	function handleTouchStart(event: TouchEvent): void {
		swiped = false;
		const [touch] = event.touches;
		const single = event.touches.length === 1 && !view?.isDrawing() && !view?.scrollsSideways();
		touchStart = single ? { x: touch.clientX, y: touch.clientY } : null;
	}

	function handleTouchEnd(event: TouchEvent): void {
		const start = touchStart;
		touchStart = null;
		const [touch] = event.changedTouches;
		if (!start || !touch) return;
		const direction = swipeDirection(touch.clientX - start.x, touch.clientY - start.y);
		if (direction === 0) return;
		swiped = true;
		turn(direction);
	}

	/** After a tap, hand the keyboard back to the page, so a pedal that sends
	 * Space turns the page instead of pressing that button again. */
	function dropFocus(event: MouseEvent): void {
		const focused = document.activeElement;
		if (event.detail > 0 && focused instanceof HTMLButtonElement) focused.blur();
	}

	// --- The screen ---

	let fullscreen = $state(false);
	const canFullscreen = document.fullscreenEnabled ?? false;

	function toggleFullscreen(): void {
		if (document.fullscreenElement) void document.exitFullscreen();
		else void document.documentElement.requestFullscreen().catch(() => {});
	}

	// Keep the screen on. The browser drops the lock whenever the page is
	// hidden, so it is asked for again each time it returns.
	onMount(() => {
		let lock: WakeLockSentinel | undefined;
		let gone = false;
		const request = async () => {
			if (document.visibilityState !== 'visible') return;
			try {
				const next = await navigator.wakeLock?.request('screen');
				if (gone) void next?.release();
				else lock = next;
			} catch {
				// Refused (low battery) or not supported.
			}
		};
		void request();
		document.addEventListener('visibilitychange', request);
		return () => {
			gone = true;
			document.removeEventListener('visibilitychange', request);
			void lock?.release().catch(() => {});
			clearTimeout(settleTimer);
			if (document.fullscreenElement) void document.exitFullscreen();
		};
	});

	const exitHref = $derived(setData ? lh(`/groups/${setData.setList.group_id}?tab=tracks`) : lh('/home'));
</script>

<svelte:head><title>{title}</title></svelte:head>
<svelte:window onkeydown={handleKey} onclick={dropFocus} />
<svelte:document onfullscreenchange={() => (fullscreen = !!document.fullscreenElement)} />

<div class="perform">
	{#if loadState !== 'ready' || !setData || !current}
		<div class="message">
			{#if loadState === 'loading'}
				<p>{m.perform_loading()}</p>
			{:else if loadState === 'loggedOut'}
				<a class="btn btn-primary" href={lh(`/login?redirectTo=${page.url.pathname}`)}>{m.perform_log_in()}</a>
			{:else if loadState === 'unreachable'}
				<p>{m.perform_unreachable()}</p>
				<button type="button" class="btn btn-primary" onclick={load}>{m.piece_retry()}</button>
			{:else}
				<p>{loadState === 'ready' ? m.perform_empty() : m.perform_not_found()}</p>
			{/if}
			{#if loadState !== 'loading'}
				<a class="text-link" href={exitHref}>{m.perform_exit()}</a>
			{/if}
		</div>
	{:else}
		{@const surface = surfaceOf(current)}
		{@const zoom = zoomOf(current)}
		<!-- Page turns by tap and swipe; the keyboard does the same through
		     the window listener, and the controls have real buttons. -->
		<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
		<div
			class="stage"
			style:top="{headerShown ? headerHeight : 0}px"
			onclickcapture={handleClick}
			ontouchstart={handleTouchStart}
			ontouchend={handleTouchEnd}
		>
			{#each mounted as { item, offset } (item.id)}
				<PerformPiece
					bind:this={views[item.id]}
					{item}
					surface={surfaceOf(item)}
					zoom={zoomOf(item)}
					active={offset === 0}
					startAtEnd={offset < 0 || openAtEnd === item.id}
					userId={setData.userId}
					isAdmin={setData.isAdmin}
					bind:showDirector
					panel={chrome}
					onReady={() => {
						readyIds.add(item.id);
						handleReady(item);
					}}
					onPosition={(page, pages) => (position = { page, pages })}
				/>
			{/each}
		</div>

		<!-- Out of the way of the pen, which has its own toolbar. -->
		{#if headerShown}
			<header bind:offsetHeight={headerHeight}>
				<a class="tool" href={exitHref} aria-label={m.perform_exit()}>✕</a>
				<button
					type="button"
					class="heading"
					aria-expanded={listOpen}
					aria-label="{m.perform_pieces()}: {current.title}"
					onclick={() => (listOpen = !listOpen)}
				>
					<strong>{current.title}</strong>
					<span>
						{title} · {m.perform_position({ number: index + 1, total: items.length })}
						{#if fromDevice}· {m.perform_showing_saved()}{/if}
					</span>
				</button>
				{#if current.has_pdf && current.has_music}
					<div class="segmented" role="group">
						{#each [['pdf', m.perform_pdf()], ['score', m.perform_score()]] as const as [value, label] (value)}
							<button
								type="button"
								class:active={surface === value}
								aria-pressed={surface === value}
								onclick={() => setPrefs(current, { surface: value })}>{label}</button
							>
						{/each}
					</div>
				{/if}
				<!-- The pen's own corner button is easy to miss; this is the
				     labelled way in. The bar steps aside while drawing, and the
				     pen's toolbar puts it away again. -->
				<button type="button" class="draw" onclick={() => view?.toggleDrawing()}>
					<span aria-hidden="true">✎</span>
					{m.perform_draw()}
				</button>
				<div class="zoom">
					<button type="button" class="tool" disabled={zoom <= MIN_ZOOM} onclick={() => zoomBy(-0.1)} aria-label={m.zoom_out()}>−</button>
					<button type="button" class="tool" disabled={zoom >= MAX_ZOOM} onclick={() => zoomBy(0.1)} aria-label={m.zoom_in()}>+</button>
				</div>
				{#if canFullscreen}
					<button
						type="button"
						class="tool"
						onclick={toggleFullscreen}
						aria-label={fullscreen ? m.perform_exit_fullscreen() : m.perform_fullscreen()}>⛶</button
					>
				{/if}
			</header>

			{#if listOpen}
				<section class="list" aria-label={m.perform_pieces()}>
					<ol>
						{#each setData.setList.items as item (item.id)}
							{@const target = items.indexOf(item)}
							<li>
								<button
									type="button"
									class:active={target === index}
									aria-current={target === index}
									disabled={target < 0}
									onclick={() => {
										listOpen = false;
										void goToPiece(target, 'start');
									}}
								>
									<span>{item.title}</span>
									<small>{target < 0 ? m.perform_no_score() : (item.composer ?? '')}</small>
								</button>
							</li>
						{/each}
					</ol>
					<label class="checkline">
						<input type="checkbox" bind:checked={showDirector} />
						<span>{m.markup_show_director()}</span>
					</label>
					{#if offlineSupported()}
						<div class="offline">
							{#if offline === 'saving'}
								<p role="status">{m.perform_saving({ percent: Math.round(offlineProgress * 100) })}</p>
							{:else if offline === 'saved'}
								<p role="status">✓ {m.perform_saved_offline()}</p>
								<button type="button" class="text-link" onclick={removeOffline}>{m.perform_remove_offline()}</button>
							{:else}
								<button type="button" class="btn btn-outline" onclick={saveOffline}>{m.perform_save_offline()}</button>
								{#if offline === 'failed'}<p class="error" role="alert">{m.perform_save_failed()}</p>{/if}
							{/if}
						</div>
					{/if}
					<p class="help">{m.perform_help()}</p>
				</section>
			{/if}
		{/if}

		{#if chrome || view?.isDrawing()}
			<!-- The pen takes over the taps, so turning needs buttons then. -->
			<nav>
				{#if view?.isDrawing()}
					<button type="button" class="done-drawing" onclick={() => view?.toggleDrawing()}>{m.perform_done_drawing()}</button>
				{/if}
				<button type="button" class="tool" onclick={() => turn(-1, true)} aria-label={m.perform_previous()}>‹</button>
				<span aria-label={m.perform_page_of(position)}>{position.pages > 0 ? `${position.page} / ${position.pages}` : '…'}</span>
				<button type="button" class="tool" onclick={() => turn(1, true)} aria-label={m.perform_next()}>›</button>
			</nav>
		{/if}
	{/if}
</div>

<style>
	.perform {
		position: fixed;
		inset: 0;
		z-index: 20;
		background: var(--bg);
		color: var(--text);
		/* A double tap to turn two pages must not zoom, nor a long press on
		   the music select it. */
		touch-action: manipulation;
		user-select: none;
		-webkit-user-select: none;
	}

	/* Safari won't let a field inside that be typed in otherwise. */
	.perform :global(input) {
		user-select: text;
		-webkit-user-select: text;
	}

	.message {
		height: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 1rem;
		padding: 1.5rem;
		text-align: center;
	}

	.stage {
		position: absolute;
		inset: 0;
		/* Below the controls, whatever the score stacks inside. */
		isolation: isolate;
	}

	header,
	nav,
	.list {
		position: absolute;
		background: var(--surface);
		border: 1px solid var(--border);
		box-shadow: var(--shadow);
	}

	header {
		top: 0;
		left: 0;
		right: 0;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: calc(0.4rem + env(safe-area-inset-top, 0px)) 0.6rem 0.4rem;
		border-width: 0 0 1px;
	}

	.heading {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.heading > * {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.heading span {
		font-size: 0.75rem;
		color: var(--text-muted);
	}

	.tool {
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2.75rem;
		height: 2.75rem;
		border: 0;
		border-radius: var(--radius-full);
		background: none;
		color: inherit;
		font: inherit;
		font-size: 1.25rem;
		text-decoration: none;
		cursor: pointer;
	}

	.tool:hover:not(:disabled) {
		background: var(--surface-2);
	}

	.tool:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.draw {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 2.1rem;
		padding: 0 0.9rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-full);
		background: var(--surface);
		color: inherit;
		font: inherit;
		font-size: 0.875rem;
		cursor: pointer;
	}

	.done-drawing {
		min-height: 2.1rem;
		margin-left: 0.3rem;
		padding: 0 0.9rem;
		border: 0;
		border-radius: var(--radius-full);
		background: var(--accent);
		color: var(--accent-contrast);
		font: inherit;
		font-size: 0.875rem;
		cursor: pointer;
	}

	.draw:hover {
		background: var(--surface-2);
	}

	.segmented {
		display: flex;
		padding: 3px;
		border-radius: var(--radius-full);
		background: var(--surface-2);
	}

	.segmented button {
		min-height: 2.1rem;
		padding: 0 0.8rem;
		border: 0;
		border-radius: var(--radius-full);
		background: none;
		color: inherit;
		font: inherit;
		font-size: 0.8125rem;
		font-weight: 700;
		cursor: pointer;
	}

	.segmented button.active {
		background: var(--accent);
		color: var(--accent-contrast);
	}

	.zoom {
		display: flex;
	}

	nav {
		right: 0.75rem;
		bottom: calc(0.75rem + env(safe-area-inset-bottom, 0px));
		display: flex;
		align-items: center;
		border-radius: var(--radius-full);
		font-size: 0.875rem;
		font-variant-numeric: tabular-nums;
	}

	.list {
		top: calc(3.9rem + env(safe-area-inset-top, 0px));
		left: 0.6rem;
		width: min(24rem, calc(100% - 1.2rem));
		max-height: calc(100% - 8.5rem);
		overflow-y: auto;
		padding: 0.6rem;
		border-radius: var(--radius-lg);
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}

	ol {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li button {
		width: 100%;
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.7rem 0.75rem;
		border: 0;
		border-radius: var(--radius-md);
		background: none;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	li button:disabled {
		opacity: 0.5;
		cursor: default;
	}

	li button.active {
		background: var(--surface-2);
		font-weight: 700;
	}

	small,
	.help {
		color: var(--text-muted);
	}

	.checkline,
	.offline,
	.help {
		margin: 0;
		padding: 0 0.75rem;
		font-size: 0.875rem;
	}

	.offline {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.75rem;
	}

	.offline p {
		margin: 0;
	}

	@media (max-width: 560px) {
		header .zoom {
			display: none;
		}
	}
</style>
