<script lang="ts">
	import EngineScoreView from './EngineScoreView.svelte';
	import ScoreZoomControls from './score/ScoreZoomControls.svelte';
	import ScoreRenderBadge from './score/ScoreRenderBadge.svelte';
	import type { StaffLayoutSection } from '$lib/musicxml/adaptiveStaffLayout';
	import type { ScoreMarkup } from './score/scoreMarkup.svelte';
	import type { ScoreGeometry } from './score/scoreGeometry';
	import type { DisplayMode } from '$lib/midi/types';
	import type { ResolvedTheme } from '$lib/theme';

	interface Marker {
		id: string;
		positionWholeNotes: number;
	}

	let {
		sections,
		positionWholeNotes,
		displayMode,
		scoreTheme,
		onNoteClick,
		annotations = [],
		annotateMode = false,
		onAnnotationPlace,
		onAnnotationMarkerClick,
		zoom = $bindable(1),
		rendering = $bindable(false),
		showBadge = true,
		showZoomControls = true,
		cursorVisible = true,
		markup,
		onLayout
	}: {
		sections: StaffLayoutSection[];
		positionWholeNotes: number;
		displayMode?: DisplayMode;
		scoreTheme?: ResolvedTheme;
		onNoteClick?: (wholeNotes: number, midiPitch: number | null) => void;
		annotations?: Marker[];
		annotateMode?: boolean;
		onAnnotationPlace?: (wholeNotes: number) => void;
		onAnnotationMarkerClick?: (id: string) => void;
		zoom?: number;
		rendering?: boolean;
		showBadge?: boolean;
		showZoomControls?: boolean;
		/** False hides the playback cursor in every section. */
		cursorVisible?: boolean;
		/** Hand-drawn markup over the score; leave out for none. */
		markup?: ScoreMarkup;
		/** Where a section's measures ended up, after each layout. */
		onLayout?: (section: number, geometry: ScoreGeometry) => void;
	} = $props();

	let views = $state<
		Record<
			number,
			{
				scrollCursorIntoView(): void;
				stepSelection(direction: 1 | -1): boolean;
				stepStaff(direction: 1 | -1): boolean;
			}
		>
	>({});
	let renderingSections = $state<boolean[]>([]);
	let sectionAnnotations = $derived(sections.map((section, index) =>
		annotations
			.filter((marker) => marker.positionWholeNotes >= section.startWholeNotes &&
				(marker.positionWholeNotes < section.endWholeNotes || index === sections.length - 1))
			.map((marker) => ({ ...marker, positionWholeNotes: marker.positionWholeNotes - section.startWholeNotes }))
	));
	const markupFor = (section: StaffLayoutSection, index: number) =>
		markup && { markup, section: index, firstMeasure: section.firstMeasure - 1, staffKeys: section.staffKeys };
	let activeIndex = $derived.by(() => {
		const index = sections.findIndex((section, i) =>
			positionWholeNotes >= section.startWholeNotes &&
			(positionWholeNotes < section.endWholeNotes || i === sections.length - 1)
		);
		return index >= 0 ? index : positionWholeNotes < sections[0]?.startWholeNotes ? 0 : sections.length - 1;
	});

	$effect(() => {
		rendering = renderingSections.some(Boolean);
	});

	// The active view's own jump already walks up to whichever ancestor
	// scrolls and centers its cursor there, so a second scroll of the
	// section wrapper would only fight it.
	export function scrollCursorIntoView(): void {
		views[activeIndex]?.scrollCursorIntoView();
	}

	// Arrow keys move the selected note (see `EngineScoreView`'s keyboard
	// section). Only the section holding the selection answers `true`; each
	// step stays inside that section.
	export function stepSelection(direction: 1 | -1): boolean {
		return Object.values(views).some((view) => view.stepSelection(direction));
	}

	export function stepStaff(direction: 1 | -1): boolean {
		return Object.values(views).some((view) => view.stepStaff(direction));
	}
</script>

<!-- One zoom pill and one render badge for every section: each inner
	 EngineScoreView would otherwise draw its own, stacking up to three of each. -->
<div class="adaptive-score score-tokens">
	{#if showZoomControls}
		<ScoreZoomControls bind:zoom />
	{/if}
	{#each sections as section, index (section.firstMeasure)}
		<div class="score-section">
			<EngineScoreView
				bind:this={views[index]}
				bind:zoom
				bind:rendering={() => renderingSections[index] ?? false, (value) => (renderingSections[index] = value)}
				showBadge={false}
				showZoomControls={false}
				xml={section.xml}
				{displayMode}
				staffVisualStates={section.staffVisualStates}
				{scoreTheme}
				positionWholeNotes={positionWholeNotes - section.startWholeNotes}
				cursorActive={cursorVisible && activeIndex === index}
				markup={markupFor(section, index)}
				onLayout={onLayout && ((geometry) => onLayout(index, geometry))}
				onNoteClick={(position, midiPitch) => onNoteClick?.(position + section.startWholeNotes, midiPitch)}
				annotations={sectionAnnotations[index]}
				{annotateMode}
				onAnnotationPlace={(position) => onAnnotationPlace?.(position + section.startWholeNotes)}
				{onAnnotationMarkerClick}
			/>
		</div>
	{/each}
	{#if rendering && showBadge}
		<ScoreRenderBadge />
	{/if}
</div>

<style>
	.adaptive-score {
		position: relative;
	}

	.score-section + .score-section {
		margin-top: 0.75rem;
	}
</style>
