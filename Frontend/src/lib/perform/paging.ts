// Page turns for the performance view: where to stop scrolling so that every
// turn starts at the top of a PDF page or a line of music, never halfway
// through one. Pure, so it can be tested without a score.

/** Something that should stay whole: a PDF page, or one line of music, in px
 * from the top of the scrolled content. */
export interface Block {
	top: number;
	bottom: number;
	/** What it starts with (page index, or first measure), increasing from
	 * block to block. Finds the place again after the score reflows. */
	key: number;
}

/** Shared by two consecutive screens of a block taller than the screen, so
 * the eye finds its line again. */
const OVERLAP = 0.12;
/** Scroll positions come back rounded. */
const SLOP = 2;

/** The scroll position of every page turn: as many whole blocks as fit, and
 * even steps through a block that is taller than the screen. */
export function pageStops(blocks: readonly Block[], view: number): number[] {
	if (view <= 0) return [];
	const stops: number[] = [];
	for (let i = 0; i < blocks.length; ) {
		const { top, bottom } = blocks[i];
		const height = bottom - top;
		if (height > view + SLOP) {
			const overlap = view * OVERLAP;
			const screens = Math.ceil((height - overlap) / (view - overlap));
			for (let step = 0; step < screens; step++) stops.push(top + (step * (height - view)) / (screens - 1));
			i++;
			continue;
		}
		stops.push(top);
		while (i < blocks.length && blocks[i].bottom - top <= view + SLOP) i++;
	}
	return stops;
}

/** The turn after `scrollTop`, or `null` when the end is on screen. */
export function nextStop(stops: readonly number[], scrollTop: number): number | null {
	return stops.find((stop) => stop > scrollTop + SLOP) ?? null;
}

export function previousStop(stops: readonly number[], scrollTop: number): number | null {
	return stops.findLast((stop) => stop < scrollTop - SLOP) ?? null;
}

/** Which stop is on screen, for "page 2 of 5". */
export function stopIndex(stops: readonly number[], scrollTop: number): number {
	return Math.max(0, stops.findLastIndex((stop) => stop <= scrollTop + SLOP));
}

/** A place in the music, independent of the layout. */
export interface Place {
	key: number;
	/** How far down its block, 0 to 1. */
	fraction: number;
}

export function placeAt(blocks: readonly Block[], scrollTop: number): Place | null {
	const block = blocks.findLast((candidate) => candidate.top <= scrollTop + SLOP) ?? blocks[0];
	if (!block) return null;
	const fraction = (scrollTop - block.top) / (block.bottom - block.top);
	return { key: block.key, fraction: Math.min(1, Math.max(0, fraction)) };
}

/** The stop that shows `place` on the current layout. */
export function stopFor(blocks: readonly Block[], stops: readonly number[], place: Place): number {
	const block = blocks.findLast((candidate) => candidate.key <= place.key) ?? blocks[0];
	if (!block) return 0;
	const at = block.top + (block.key === place.key ? place.fraction * (block.bottom - block.top) : 0);
	return stops[stopIndex(stops, at)] ?? 0;
}

export type TapZone = 'previous' | 'toggle' | 'next';

/** Tapping the edges turns the page, the middle shows the controls. */
export function tapZone(x: number, width: number): TapZone {
	if (x < width * 0.3) return 'previous';
	return x > width * 0.7 ? 'next' : 'toggle';
}

/** Page-turn direction of a finished drag, or 0 when it wasn't a swipe. */
export function swipeDirection(dx: number, dy: number): 1 | 0 | -1 {
	if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
	return dx < 0 ? 1 : -1;
}

/** What a key does. Bluetooth pedals pose as a keyboard and send one of
 * these pairs, depending on their mode. */
export function keyDirection(key: string, shift = false): 1 | 0 | -1 {
	switch (key) {
		case 'ArrowRight':
		case 'ArrowDown':
		case 'PageDown':
		case 'Enter':
			return 1;
		case 'ArrowLeft':
		case 'ArrowUp':
		case 'PageUp':
		case 'Backspace':
			return -1;
		case ' ':
			return shift ? -1 : 1;
		default:
			return 0;
	}
}
