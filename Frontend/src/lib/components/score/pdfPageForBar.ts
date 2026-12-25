// Which page of the piece's PDF a bar is on, so the review page's PDF pane
// can follow the editor's selection. Pure numbers in and out (no DOM, no
// Svelte), so it ports as it is.
//
// A MusicXML file can say where its pages break (`<print new-page="yes">`),
// but an OMR transcription or another program's layout rarely breaks where
// the scan does. The breaks are only used when they come to as many pages as
// the PDF has; otherwise the bar's share of the piece picks the page.

/** The 0-based bar indices that start a new page, in order: what
 * `pageStartsFromBreaks` reads. Bar 0 needs no entry (page 1 always starts
 * there); an entry for it is ignored. */
export type PageBreaks = readonly number[];

/** The first bar of each page, from the score's page breaks: `[0, ...]`. */
export function pageStartsFromBreaks(breaks: PageBreaks): number[] {
	const starts = [0];
	for (const bar of [...breaks].sort((a, b) => a - b)) {
		if (bar > starts[starts.length - 1]) starts.push(bar);
	}
	return starts;
}

/** The 1-based PDF page bar `barIndex` (0-based, of `barCount`) is on, or
 * `null` when there is no PDF page or bar to go by. */
export function pdfPageForBar(
	barIndex: number,
	barCount: number,
	pageCount: number,
	breaks: PageBreaks = []
): number | null {
	if (!(pageCount >= 1) || !(barCount >= 1) || !Number.isFinite(barIndex)) return null;
	const bar = Math.max(0, Math.min(Math.floor(barIndex), barCount - 1));
	const starts = pageStartsFromBreaks(breaks.filter((b) => b < barCount));
	if (starts.length === pageCount) {
		let page = 1;
		for (let i = 1; i < starts.length; i++) if (starts[i] <= bar) page = i + 1;
		return page;
	}
	return Math.max(1, Math.min(pageCount, Math.floor((bar / barCount) * pageCount) + 1));
}
