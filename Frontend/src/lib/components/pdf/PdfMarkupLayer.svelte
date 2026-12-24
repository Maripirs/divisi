<script lang="ts">
	import { tick } from 'svelte';
	import StampShape from '$lib/components/StampShape.svelte';
	import { m } from '$lib/paraglide/messages';
	import {
		strokePathD,
		PEN_WIDTHS,
		MIN_TEXT_SIZE,
		MAX_TEXT_SIZE,
		TEXT_SIZE_NUDGE,
		type PdfMarkupController
	} from './pdfMarkup.svelte';

	/**
	 * One page's freehand-markup overlay: the SVG layer that draws saved
	 * strokes / stamps / text marks (plus the in-progress stroke preview) and
	 * the floating text-editor `<form>`. `PdfView` renders one of these per
	 * page inside its page loop. All markup state and behavior live in the
	 * shared `createPdfMarkupController`; this component is the per-page view
	 * plus the text input's own focus handling (the input ref stays here, not
	 * in the controller).
	 */
	let {
		pageIndex,
		viewWidth = 1,
		viewHeight,
		markup,
		canMarkup
	}: {
		/** The PDF page, or the score section, this layer covers. */
		pageIndex: number;
		/** The surface's size in its own units: `1` by `height / width` for a
		 * PDF page, any size for the score. The layer must have the same shape
		 * on screen. */
		viewWidth?: number;
		viewHeight: number;
		markup: PdfMarkupController;
		canMarkup: boolean;
	} = $props();

	let layer = $state<SVGSVGElement | undefined>();

	// The browser decides whether a touch scrolls when it starts, and only a
	// non-passive listener gets a say (Svelte's own `ontouchstart` is passive).
	$effect(() => {
		const element = layer;
		if (!element) return;
		const claim = (event: TouchEvent) => {
			if (markup.claimsTouch() && event.cancelable) event.preventDefault();
		};
		element.addEventListener('touchstart', claim, { passive: false });
		return () => element.removeEventListener('touchstart', claim);
	});

	function textEditorStyle(editor: NonNullable<typeof textEditor>): string {
		const unit = (layer?.getBoundingClientRect().width ?? 720) / viewWidth;
		return [
			`left: ${(editor.x / viewWidth) * 100}%`,
			`top: ${(editor.y / viewHeight) * 100}%`,
			`color: ${inkFor(editor.color)}`,
			`font-size: ${Math.max(14, Math.round(editor.width * unit))}px`
		].join('; ');
	}

	/** The near-black pen would vanish on the score's dark theme, so there it
	 * takes the theme's own ink. A PDF page is always white. */
	const inkFor = (color: string) => (markup.onScore && color === '#111827' ? 'var(--text)' : color);

	/** A group-layer mark the caller can't edit right now: render it in the
	 * muted / dashed "director" treatment (mirrors F20's PieceNotesPanel). */
	const directorLook = (mark: Parameters<typeof markup.isMarkInteractive>[0]) =>
		mark.scope === 'group' && !markup.isMarkInteractive(mark);

	// Local `$derived` alias so `{#if textEditor && ...}` narrows the way it
	// did when this markup lived inline in `PdfView` (Svelte narrows a plain
	// identifier, not a `markup.textEditor` member access). Read-only: writes
	// go back through the controller.
	const textEditor = $derived(markup.textEditor);

	let textEditorInput = $state<HTMLInputElement | undefined>();

	// Focus (and select) this page's text field whenever the editor opens on
	// this page, and again on the blur-guard re-focus path. Both bump
	// `markup.textEditorFocusRequest`, which this effect depends on.
	$effect(() => {
		markup.textEditorFocusRequest;
		if (textEditor && textEditor.pageIndex === pageIndex) void focusTextEditor();
	});

	async function focusTextEditor(): Promise<void> {
		await tick();
		textEditorInput?.focus();
		textEditorInput?.select();
	}
</script>

<!-- F22: the SVG also mounts for a cue-only viewer (guests included, where
     `canMarkup` is false) whenever cues are on the page. `marksForPage` still
     filters non-cue marks out when their layer toggle is off, so nothing else
     needs guarding; the text-editor `<form>` below stays behind `textEditor`,
     which only exists in annotation mode (⇒ `canMarkup`). -->
{#if (canMarkup && (markup.showMine || markup.showDirector)) || markup.cuesVisible}
	<svg
		class="markup-layer"
		class:markup-layer--editable={markup.annotationMode}
		class:markup-layer--active={markup.annotationMode && markup.tool !== null}
		class:markup-layer--fingers-scroll={!markup.fingerDraws}
		bind:this={layer}
		viewBox="0 0 {viewWidth} {viewHeight}"
		preserveAspectRatio="xMidYMid meet"
		role="presentation"
		onpointerdown={(e) => markup.handleMarkupPointerDown(e, pageIndex)}
		onpointermove={(e) => markup.handleMarkupPointerMove(e, pageIndex)}
		onpointerup={markup.handleMarkupPointerUp}
		onpointercancel={markup.handleMarkupPointerCancel}
	>
		{#each markup.marksForPage(pageIndex) as mark (mark.id)}
			{#if mark.kind === 'stroke' && mark.points}
				<path
					class:markup-mark--director={directorLook(mark)}
					d={(mark.segments ?? [mark.points]).map(strokePathD).join(' ')}
					stroke={inkFor(mark.color)}
					stroke-width={mark.width ?? PEN_WIDTHS[1]}
					fill="none"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			{:else if mark.kind === 'stamp' && mark.x !== null && mark.y !== null}
				<g
					class="stamp-mark"
					class:markup-mark--director={directorLook(mark)}
					style:color={inkFor(mark.color)}
					transform={`translate(${mark.x} ${mark.y}) scale(${markup.sizeForStamp(mark)})`}
				>
					<StampShape type={mark.stampType} />
				</g>
			{:else if mark.kind === 'cue' && mark.x !== null && mark.y !== null}
				<!-- F22: tap to jump the reference recording to `mark.timeMs`.
				     Tappable even outside annotation mode (a plain "play from
				     here"); drag-to-move + select-to-edit only when the cue is
				     interactive for this caller. -->
				<g
					class="cue-mark"
					class:cue-mark--selected={markup.selectedCueId === mark.id}
					class:cue-mark--editable={markup.annotationMode && markup.isMarkInteractive(mark)}
					class:markup-mark--director={directorLook(mark)}
					style:color={inkFor(mark.color)}
					transform={`translate(${mark.x} ${mark.y})`}
					role="button"
					tabindex="0"
					aria-label={m.markup_cue_jump()}
					onpointerdown={(e) => markup.handleCuePointerDown(e, mark, pageIndex)}
					onpointermove={markup.handleCuePointerMove}
					onpointerup={(e) => markup.handleCuePointerUp(e, mark)}
					onpointercancel={() => markup.handleCuePointerCancel(mark)}
					onkeydown={(event) => {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault();
							markup.handleCuePointerUp(new PointerEvent('pointerup'), mark);
						}
					}}
				>
					<circle class="cue-disc" r="0.016" fill="currentColor" />
					<path class="cue-play" d="M -0.005 -0.007 L -0.005 0.007 L 0.008 0 Z" />
				</g>
			{:else if mark.kind === 'text' && mark.x !== null && mark.y !== null && mark.text}
				<g
					class="text-mark"
					class:text-mark--editable={markup.annotationMode && markup.isMarkInteractive(mark)}
					class:markup-mark--director={directorLook(mark)}
					style:color={inkFor(mark.color)}
					transform={`translate(${mark.x} ${mark.y})`}
					role="button"
					tabindex={markup.annotationMode && markup.isMarkInteractive(mark) ? 0 : -1}
					aria-label={m.markup_text_field()}
					onpointerdown={(e) => markup.handleTextPointerDown(e, mark, pageIndex)}
					onpointermove={markup.handleTextPointerMove}
					onpointerup={(e) => markup.handleTextPointerUp(e, mark, pageIndex)}
					onpointercancel={() => markup.handleTextPointerCancel(mark)}
					onkeydown={(event) => {
						if ((event.key === 'Enter' || event.key === ' ') && markup.annotationMode && markup.isMarkInteractive(mark)) {
							event.preventDefault();
							markup.openTextEditorForMark(mark, pageIndex);
						}
					}}
				>
					<rect
						class="text-mark-hitbox"
						x="-0.006"
						y="-0.006"
						width={markup.textHitWidth(mark) + 0.012}
						height={markup.sizeForText(mark) * 1.25}
						rx="0.004"
					/>
					<text x="0" y="0" font-size={markup.sizeForText(mark)} fill="currentColor" dominant-baseline="hanging">{mark.text}</text>
				</g>
			{/if}
		{/each}
		{#if markup.activeStroke && markup.activeStrokePage === pageIndex}
			<path
				d={strokePathD(markup.activeStroke)}
				stroke={inkFor(markup.penColor)}
				stroke-width={markup.penWidth}
				fill="none"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		{/if}
	</svg>
	{#if textEditor && textEditor.pageIndex === pageIndex}
		<form
			class="text-editor"
			style={textEditorStyle(textEditor)}
			onsubmit={(event) => {
				event.preventDefault();
				markup.commitTextEditor();
			}}
		>
			<!-- `pointerdown` preventDefault keeps focus in the field so the
			     blur-commit does not fire (and null `textEditor`) before these
			     handlers run. -->
			<div class="text-editor-tools">
				<button
					type="button"
					onpointerdown={(event) => event.preventDefault()}
					onclick={() => markup.nudgeTextEditorSize(-TEXT_SIZE_NUDGE)}
					disabled={textEditor.width <= MIN_TEXT_SIZE}
					aria-label={m.markup_text_smaller()}
				>
					−
				</button>
				<button
					type="button"
					onpointerdown={(event) => event.preventDefault()}
					onclick={() => markup.nudgeTextEditorSize(TEXT_SIZE_NUDGE)}
					disabled={textEditor.width >= MAX_TEXT_SIZE}
					aria-label={m.markup_text_larger()}
				>
					+
				</button>
				<button
					type="button"
					class="text-editor-delete"
					onpointerdown={(event) => event.preventDefault()}
					onclick={() => markup.deleteTextEditorMark()}
					aria-label={m.markup_text_delete()}
				>
					×
				</button>
			</div>
			<input
				bind:this={textEditorInput}
				value={textEditor.value}
				oninput={(event) => markup.setTextEditorValue((event.currentTarget as HTMLInputElement).value)}
				onkeydown={(event) => {
					if (event.key === 'Escape') markup.cancelTextEditor();
				}}
				onblur={() => markup.handleTextEditorBlur()}
				aria-label={m.markup_text_field()}
			/>
		</form>
	{/if}
{/if}

<style>
	.markup-layer {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		touch-action: pan-x pan-y;
		pointer-events: none;
	}

	.markup-layer--editable {
		pointer-events: auto;
	}

	.markup-layer--active {
		/* A tool is armed: a single-finger drag draws instead of scrolling
		   the page, so native panning has to be fully handed over here. */
		touch-action: none;
		cursor: crosshair;
	}

	/* Drawing with a stylus: fingers go back to scrolling natively. The
	   stylus itself is kept from scrolling by the `touchstart` listener. */
	.markup-layer--active.markup-layer--fingers-scroll {
		touch-action: pan-x pan-y;
	}

	/* The shared director layer shown to someone who can't edit it right now:
	   muted and, for strokes, dashed, the same "not yours to touch" read as
	   F20's PieceNotesPanel director notes. */
	.markup-mark--director {
		opacity: 0.55;
	}

	path.markup-mark--director {
		stroke-dasharray: 0.012 0.009;
	}

	.stamp-mark {
		pointer-events: none;
	}

	/* F22: a cue is tappable even when annotation mode is off (a plain "jump
	   the recording here"), so it opts back into pointer events regardless of
	   the layer's `pointer-events: none`. */
	.cue-mark {
		pointer-events: auto;
		cursor: pointer;
	}

	.cue-mark--editable {
		cursor: move;
	}

	.cue-play {
		fill: var(--surface);
	}

	.cue-mark--selected .cue-disc {
		stroke: var(--text);
		stroke-width: 0.004;
	}

	.text-mark {
		pointer-events: none;
	}

	.markup-layer--editable .text-mark--editable {
		pointer-events: auto;
		cursor: move;
	}

	.text-mark-hitbox {
		fill: transparent;
	}

	.text-mark text {
		font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
		font-weight: 750;
		paint-order: stroke;
		stroke: var(--surface);
		stroke-width: 0.003;
		stroke-linejoin: round;
		user-select: none;
	}

	.text-editor {
		position: absolute;
		z-index: 2;
		transform: translate(-0.25rem, -0.25rem);
		margin: 0;
		color: inherit;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.25rem;
	}

	/* Sits just above the field while a text is being written or edited:
	   −/+ nudge its size, × drops it. */
	.text-editor-tools {
		display: flex;
		gap: 2px;
		padding: 3px;
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius-full);
		box-shadow: var(--shadow);
	}

	.text-editor-tools button {
		width: 1.75rem;
		height: 1.75rem;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		background: transparent;
		color: var(--text);
		border-radius: var(--radius-full);
		font-size: 1.05rem;
		font-weight: 700;
		line-height: 1;
		cursor: pointer;
	}

	.text-editor-tools button:hover:not(:disabled) {
		background: var(--surface-2);
	}

	.text-editor-tools button:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.text-editor-tools .text-editor-delete {
		color: var(--danger);
	}

	.text-editor input {
		min-width: 7rem;
		max-width: min(18rem, 58vw);
		border: 2px solid currentColor;
		border-radius: var(--radius-md);
		background: var(--surface);
		color: currentColor;
		box-shadow: var(--shadow);
		padding: 0.2rem 0.35rem;
		font: inherit;
		font-weight: 750;
		outline: none;
	}
</style>
