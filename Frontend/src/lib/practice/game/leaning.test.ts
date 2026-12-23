import { describe, expect, it } from 'vitest';
import { leaning, type Grade, type Hint, type JudgedNote } from './gameScore';

const notes = (...list: [Grade, Hint, number][]) =>
	new Map<number, JudgedNote>(list.flatMap(([grade, hint, count]) => Array.from({ length: count }, () => ({ grade, hint }))).entries());

describe('leaning', () => {
	it('names the side most close notes lie on', () => {
		expect(leaning(notes(['good', null, 10], ['close', 'low', 5], ['close', 'high', 1]))).toBe('low');
		expect(leaning(notes(['close', 'high', 4]))).toBe('high');
	});
	it('says nothing about a few notes, both sides, or wrong notes', () => {
		expect(leaning(notes(['close', 'low', 3]))).toBeNull();
		expect(leaning(notes(['close', 'low', 5], ['close', 'high', 4]))).toBeNull();
		expect(leaning(notes(['miss', 'low', 9]))).toBeNull();
		expect(leaning(new Map())).toBeNull();
	});
});
