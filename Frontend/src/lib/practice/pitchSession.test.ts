import { describe, expect, it } from 'vitest';
import { centsFrom } from './pitchSession';

describe('centsFrom', () => {
	it('measures cents from the target, sharp positive', () => {
		expect(centsFrom(60.2, 60, false)).toBeCloseTo(20);
		expect(centsFrom(59.5, 60, false)).toBeCloseTo(-50);
	});

	it('keeps the octave unless any octave is accepted', () => {
		expect(centsFrom(48, 60, false)).toBe(-1200);
		expect(centsFrom(48, 60, true)).toBe(0);
		expect(centsFrom(72.3, 60, true)).toBeCloseTo(30);
	});

	it('folds into the nearest octave, -600 up to 600', () => {
		expect(centsFrom(67, 60, true)).toBe(-500);
		expect(centsFrom(66, 60, true)).toBe(-600);
		expect(centsFrom(65, 60, true)).toBe(500);
	});
});
