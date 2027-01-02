import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageBlockOut } from '$lib/server/backendTypes';
import { m } from '$lib/paraglide/messages';
import { answersAtStake, latestBlock, refusalText, rememberBlock, sendAnswer } from './answers';

const block = (id: string): PageBlockOut => ({ id, type: 'poll', config: {}, responses: null, response_count: 0 });

describe('answers', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('an answered block replaces the loaded one until the next load', () => {
		const loaded = block('a');
		const answered = { ...loaded, response_count: 1 };
		expect(latestBlock(loaded)).toBe(loaded);
		rememberBlock(loaded, answered);
		expect(latestBlock(loaded)).toBe(answered);
		expect(latestBlock(block('a')).response_count).toBe(0);
	});

	it('tells a refusal to confirm from any other', () => {
		expect(answersAtStake('CONFIRM_RESPONSES:12: This would also delete 12 responses')).toBe(12);
		expect(answersAtStake('Add at least one item')).toBeNull();
		expect(refusalText('SEVERAL_ANSWERS:2: 2 people')).toBe(m.blocks_several_answers({ count: '2' }));
		expect(refusalText('Add at least one item')).toBe('Add at least one item');
	});

	it('a dead connection is a verdict, not an exception', async () => {
		vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')));
		expect(await sendAnswer('/x', { action: 'withdraw', itemId: 'i', pageId: 'p', blockId: 'b' })).toEqual({
			ok: false,
			error: 'server'
		});
	});
});
