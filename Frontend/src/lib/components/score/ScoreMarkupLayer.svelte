<script lang="ts">
	import PdfMarkupLayer from '$lib/components/pdf/PdfMarkupLayer.svelte';
	import { unitPx, type ScoreGeometry } from './scoreGeometry';
	import type { ScoreMarkupBinding } from './scoreMarkup.svelte';

	/** The markup overlay for one engraved score (or section). Sits in the
	 * score's own content box, so it scrolls and scales with the notes. */
	let { binding, geometry }: { binding: ScoreMarkupBinding; geometry: ScoreGeometry } = $props();

	$effect(() => {
		const { markup, section, firstMeasure, staffKeys } = binding;
		markup.setSection(section, { firstMeasure, staffKeys, geometry });
		return () => markup.removeSection(section);
	});

	const unit = $derived(unitPx(geometry));
</script>

<div class="score-markup" style:width="{geometry.width}px" style:height="{geometry.height}px">
	<PdfMarkupLayer
		pageIndex={binding.section}
		viewWidth={geometry.width / unit}
		viewHeight={geometry.height / unit}
		markup={binding.markup.controller}
		canMarkup={binding.markup.canMarkup}
	/>
</div>

<style>
	.score-markup {
		position: absolute;
		left: 0;
		top: 0;
		/* Above the engraving (the engine's canvas is sticky) and the cursor. */
		z-index: 3;
		pointer-events: none;
	}
</style>
