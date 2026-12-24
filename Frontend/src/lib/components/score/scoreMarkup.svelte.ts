// Drawing on the engraved score: the shared markup controller
// (`pdf/pdfMarkup.svelte.ts`) pointed at a surface that reflows. The score
// views report where their measures ended up after every layout; this places
// the stored marks on that and anchors new ones to it (`scoreGeometry.ts`).
//
// One of these serves a whole piece, including one engraved as several
// sections (`AdaptiveScoreView`), so there is one toolbar and one undo stack.

import { untrack } from 'svelte';
import { createPdfMarkupController, type PdfMarkupControllerDeps } from '$lib/components/pdf/pdfMarkup.svelte';
import {
	encodePoint,
	encodeStroke,
	placeMark,
	type ScoreGeometry,
	type ScorePlacement
} from './scoreGeometry';

type Section = ScorePlacement & { geometry: ScoreGeometry | null };

type Deps = Pick<
	PdfMarkupControllerDeps,
	| 'pieceId'
	| 'canMarkup'
	| 'currentUserId'
	| 'getShowMine'
	| 'setShowMine'
	| 'getShowDirector'
	| 'setShowDirector'
	| 'isOwningGroupAdmin'
>;

/** Must be called while a component initialises (it registers cleanup). */
export function createScoreMarkup(deps: Deps) {
	let sections = $state.raw<Record<number, Section>>({});

	const controller = createPdfMarkupController({
		...deps,
		scoreSurface: {
			place(mark, index) {
				const section = sections[index];
				return section?.geometry ? placeMark(section.geometry, section, mark) : null;
			},
			encodePoint(index, point) {
				const section = sections[index];
				return section?.geometry ? encodePoint(section.geometry, section, point) : null;
			},
			encodeStroke(index, points) {
				const section = sections[index];
				return section?.geometry ? encodeStroke(section.geometry, section, points) : null;
			}
		},
		aspectFor: () => 1,
		// Cues time a recording against a PDF page; the score has its own
		// playback position.
		getReferencePositionMs: () => null,
		canPlaceCue: () => false,
		audioSourceIsReference: () => false,
		onCueTap: () => {},
		cueLoader: () => null
	});

	$effect(() => controller.syncMarksForVisibility());
	$effect(() => controller.syncAnnotationModeWithVisibility());

	return {
		controller,
		get canMarkup() {
			return deps.canMarkup();
		},
		// Called from the layers' effects, which must not re-run on their own
		// (or each other's) report.
		setSection(index: number, section: Section): void {
			sections = { ...untrack(() => sections), [index]: section };
		},
		removeSection(index: number): void {
			const { [index]: _gone, ...rest } = untrack(() => sections);
			sections = rest;
		}
	};
}

export type ScoreMarkup = ReturnType<typeof createScoreMarkup>;

/** What a score view needs to carry a markup layer. */
export interface ScoreMarkupBinding extends ScorePlacement {
	markup: ScoreMarkup;
	section: number;
}
