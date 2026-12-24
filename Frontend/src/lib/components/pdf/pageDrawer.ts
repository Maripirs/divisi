import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

/** iOS refuses canvases with more pixels than this. */
const MAX_CANVAS_PIXELS = 16_000_000;

/** Device pixels per CSS pixel to draw a page at: the screen's own, less
 * when a page that size would not fit in one canvas. */
export function drawRatio(width: number, height: number, screenRatio: number): number {
	return Math.min(screenRatio, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
}

export interface PageDrawerDeps {
	doc: () => PDFDocumentProxy | null;
	canvas: (index: number) => HTMLCanvasElement | null | undefined;
	/** The CSS width page `index` is shown at. */
	width: (index: number) => number;
	/** The pages that should be drawn now, most urgent first. */
	wanted: () => number[];
	onDrawn?: (index: number) => void;
}

/**
 * Draws a PDF's pages at the screen's full resolution, and only those the
 * host wants: an iPad gives a page's canvases a fixed amount of memory, and a
 * long score at full resolution runs out of it. The host sizes the canvases
 * with CSS, so a page keeps its place (and its old picture, stretched) until
 * it is drawn.
 */
export function createPageDrawer(deps: PageDrawerDeps) {
	/** The width each canvas is drawn for. */
	const drawn = new Map<number, number>();
	let running: { index: number; width: number; task: RenderTask } | null = null;
	let busy = false;
	let destroyed = false;

	/** Call whenever anything `deps` reads has changed. */
	async function draw(): Promise<void> {
		if (busy) {
			// The size changed under the page being drawn: don't finish it first.
			if (running && deps.width(running.index) !== running.width) running.task.cancel();
			return;
		}
		busy = true;
		try {
			for (;;) {
				const pdf = deps.doc();
				if (!pdf || destroyed) return;
				const pages = deps.wanted();
				for (const index of [...drawn.keys()]) {
					if (pages.includes(index)) continue;
					const canvas = deps.canvas(index);
					// Zero size gives the memory back at once.
					if (canvas) canvas.width = canvas.height = 0;
					drawn.delete(index);
				}
				const next = pages.find((index) => deps.canvas(index) && drawn.get(index) !== deps.width(index));
				if (next === undefined) return;
				await drawPage(pdf, next);
			}
		} finally {
			busy = false;
		}
	}

	async function drawPage(pdf: PDFDocumentProxy, index: number): Promise<void> {
		const width = deps.width(index);
		// Before the first await, so a page that can't be drawn isn't retried
		// for ever.
		drawn.set(index, width);
		// Drawn aside and copied over when done: a page being redrawn for a new
		// size keeps showing the old picture until then.
		const buffer = document.createElement('canvas');
		try {
			const page = await pdf.getPage(index + 1);
			const natural = page.getViewport({ scale: 1 });
			const height = (width * natural.height) / natural.width;
			const ratio = drawRatio(width, height, window.devicePixelRatio || 1);
			const viewport = page.getViewport({ scale: (width / natural.width) * ratio });
			buffer.width = Math.floor(viewport.width);
			buffer.height = Math.floor(viewport.height);
			if (destroyed) return;
			const task = page.render({ canvas: buffer, viewport });
			running = { index, width, task };
			await task.promise;
			const canvas = deps.canvas(index);
			if (!canvas || deps.doc() !== pdf) return;
			canvas.width = buffer.width;
			canvas.height = buffer.height;
			canvas.getContext('2d')?.drawImage(buffer, 0, 0);
			deps.onDrawn?.(index);
		} catch (error) {
			if (!destroyed && (error as { name?: string })?.name !== 'RenderingCancelledException') {
				console.warn('PDF page failed', error);
			}
		} finally {
			running = null;
			buffer.width = buffer.height = 0;
		}
	}

	return {
		draw,
		/** Another document: nothing drawn so far counts. */
		reset(): void {
			drawn.clear();
			running?.task.cancel();
		},
		destroy(): void {
			destroyed = true;
			running?.task.cancel();
		}
	};
}
