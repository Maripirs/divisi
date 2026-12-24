import { describe, expect, it } from 'vitest';
import type { MarkupMark } from '$lib/api/pieceMarkup';
import { applyMarkOp, opOutcome, withPendingOps, type MarkOp } from './markOps';

const mark = (id: string, scope: 'personal' | 'group' = 'personal') => ({ id, scope, x: 0 }) as unknown as MarkupMark;
const op = (markId: string, change: object) =>
	({ seq: '1', userId: 'u', pieceId: 'p', markId, ...change }) as unknown as MarkOp;
const ids = (marks: MarkupMark[]) => marks.map((m) => m.id);

describe('applyMarkOp', () => {
	it('adds, changes and removes', () => {
		expect(ids(applyMarkOp([mark('a')], op('b', { type: 'create', mark: mark('b') })))).toEqual(['a', 'b']);
		expect(applyMarkOp([mark('a')], op('a', { type: 'update', patch: { x: 3 } }))[0].x).toBe(3);
		expect(applyMarkOp([mark('a')], op('a', { type: 'delete' }))).toEqual([]);
	});
	it('does not double a mark the server list already has', () => {
		expect(ids(applyMarkOp([mark('a')], op('a', { type: 'create', mark: mark('a') })))).toEqual(['a']);
	});
});

describe('withPendingOps', () => {
	it('replays the queue in order onto the server list', () => {
		const ops = [
			op('b', { type: 'create', mark: mark('b') }),
			op('b', { type: 'delete' }),
			op('c', { type: 'create', mark: mark('c') })
		];
		expect(ids(withPendingOps([mark('a')], ops, () => true))).toEqual(['a', 'c']);
	});
	it('keeps another layer’s new marks out', () => {
		const ops = [op('g', { type: 'create', mark: mark('g', 'group') })];
		expect(withPendingOps([], ops, (m) => m.scope === 'personal')).toEqual([]);
	});
});

describe('opOutcome', () => {
	it('waits when nobody answered, the Backend is waking, or the session ran out', () => {
		for (const status of [0, 401, 408, 429, 500, 503]) expect(opOutcome('create', status)).toBe('retry');
	});
	it('gives up on a real refusal', () => {
		for (const status of [400, 403, 404, 409, 422]) expect(opOutcome('update', status)).toBe('reject');
	});
	it('counts deleting an already deleted mark as done', () => {
		expect(opOutcome('delete', 404)).toBe('done');
		expect(opOutcome('delete', 204)).toBe('done');
	});
});
