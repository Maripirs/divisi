// Reactive state for one two-tap bar range picker (`barRange.ts` holds the
// rules). `start`/`end` bind straight to number inputs, so a range can be
// typed as well as tapped; `picking` is the clef tool's "Pick on score":
// while it is set, the page sends taps on the score here instead of
// selecting notes, and the second tap ends it.

import { nextBarRange } from './barRange';

type Field = string | number | null | undefined;

function toNumber(value: Field): number | null {
	if (value === '' || value == null) return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

export class BarRange {
	// Strings so the inputs start out empty rather than "0"; a bound
	// number input writes numbers back.
	start = $state<Field>('');
	end = $state<Field>('');
	picking = $state(false);
	private saved: { start: Field; end: Field } | null = null;

	get startNumber(): number | null {
		return toNumber(this.start);
	}

	get endNumber(): number | null {
		return toNumber(this.end);
	}

	/** A tap on bar `n` (see `nextBarRange`). Ends picking once the range has
	 * both ends. */
	tap(n: number): void {
		const next = nextBarRange({ start: this.startNumber, end: this.endNumber }, n);
		this.start = next.start === null ? '' : String(next.start);
		this.end = next.end === null ? '' : String(next.end);
		if (this.picking && next.end !== null) {
			this.picking = false;
			this.saved = null;
		}
	}

	set(start: number, end: number): void {
		this.start = String(start);
		this.end = String(end);
	}

	/** Starts picking: the range empties so the next tap is its first bar.
	 * `cancel` puts the old one back. */
	arm(): void {
		if (this.picking) return;
		this.saved = { start: this.start, end: this.end };
		this.start = '';
		this.end = '';
		this.picking = true;
	}

	cancel(): void {
		if (!this.picking) return;
		this.picking = false;
		if (this.saved) {
			this.start = this.saved.start;
			this.end = this.saved.end;
		}
		this.saved = null;
	}
}
