import { describe, expect, it } from 'vitest';
import { measureNumberAt, pickupWholeNotesFor } from './measureNumber.ts';

const TWO_FOUR = { numerator: 2, denominator: 4 }; // half a whole note per bar

describe('measureNumberAt', () => {
	it('numbers from 1 at position 0 without a pickup', () => {
		expect(measureNumberAt(0, TWO_FOUR)).toBe(1);
		expect(measureNumberAt(0.49, TWO_FOUR)).toBe(1);
		expect(measureNumberAt(0.5, TWO_FOUR)).toBe(2);
	});

	it('calls the pickup measure 0 and counts full bars from its end', () => {
		const pickup = 1 / 8; // an eighth note
		expect(measureNumberAt(0, TWO_FOUR, pickup)).toBe(0);
		expect(measureNumberAt(0.1, TWO_FOUR, pickup)).toBe(0);
		expect(measureNumberAt(pickup, TWO_FOUR, pickup)).toBe(1);
		expect(measureNumberAt(pickup + 0.49, TWO_FOUR, pickup)).toBe(1);
		expect(measureNumberAt(pickup + 0.5, TWO_FOUR, pickup)).toBe(2);
	});
});

describe('pickupWholeNotesFor', () => {
	it('converts pickupMs at the piece tempo', () => {
		// quarter = 500ms at 120 BPM, so a 250ms eighth is 1/8 of a whole note.
		expect(pickupWholeNotesFor({ pickupMs: 250, tempoBPM: 120 })).toBe(1 / 8);
	});

	it('is undefined without a pickup', () => {
		expect(pickupWholeNotesFor({ tempoBPM: 120 })).toBeUndefined();
	});
});
