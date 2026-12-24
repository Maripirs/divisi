import { describe, expect, it } from 'vitest';
import { drawRatio } from './pageDrawer';

describe('drawRatio', () => {
	it("draws at the screen's own resolution", () => {
		expect(drawRatio(820, 1160, 2)).toBe(2);
	});

	it('draws a page too big for one canvas at what fits', () => {
		const ratio = drawRatio(2460, 3480, 2);
		expect(ratio).toBeLessThan(2);
		expect(2460 * ratio * 3480 * ratio).toBeCloseTo(16_000_000, -2);
	});
});
