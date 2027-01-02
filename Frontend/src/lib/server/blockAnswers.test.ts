import { describe, expect, it, vi } from 'vitest';
import type { AnswerRequest } from '$lib/blocks/answers';

vi.mock('$env/static/public', () => ({ PUBLIC_API_BASE_URL: 'https://api.test' }));

const { answerCall, proxyAnswer } = await import('./blockAnswers');

const at = { pageId: 'p1', blockId: 'b1' };

describe('answerCall', () => {
	it('maps each change to the route for members or guests', () => {
		const answer = answerCall('/guest/ABC', { ...at, action: 'answer', itemId: 'i1', localId: 'me', displayName: 'Gus', claimUserId: 'u9' });
		expect(answer?.path).toBe('/guest/ABC/custom-pages/p1/blocks/b1/items/i1/response');
		expect(answer?.init.method).toBe('PUT');
		expect(JSON.parse(String(answer?.init.body))).toEqual({ value: {}, local_id: 'me', display_name: 'Gus', claim_user_id: 'u9' });
		expect(answerCall('/groups/g1', { ...at, action: 'withdraw', itemId: 'i1', localId: 'a b' })).toEqual({
			path: '/groups/g1/custom-pages/p1/blocks/b1/items/i1/response?local_id=a%20b',
			init: { method: 'DELETE' }
		});
		expect(answerCall('/groups/g1', { ...at, action: 'remove', responseId: 'r1' })).toEqual({
			path: '/groups/g1/custom-pages/p1/blocks/b1/responses/r1',
			init: { method: 'DELETE' }
		});
	});

	it('keeps ids inside their place in the path, and refuses nonsense', () => {
		expect(answerCall('/groups/g1', { ...at, action: 'remove', responseId: '../../x' })?.path).toContain('/responses/..%2F..%2Fx');
		const odd = [{ ...at, action: 'answer' }, { ...at, action: 'explode', itemId: 'i' }, { action: 'withdraw', itemId: 'i' }];
		for (const request of odd) expect(answerCall('/groups/g1', request as unknown as AnswerRequest)).toBeNull();
	});
});

describe('proxyAnswer', () => {
	const ask = async (status: number, body: unknown, onOk?: () => void) => {
		const request = new Request('https://x/', { method: 'POST', body: JSON.stringify({ ...at, action: 'answer', itemId: 'i' }) });
		const res = await proxyAnswer('/groups/g1', request, {}, async () => new Response(JSON.stringify(body), { status }), onOk);
		return res.json();
	};

	it('turns every reply into a verdict', async () => {
		const onOk = vi.fn();
		expect(await ask(200, { id: 'b1' }, onOk)).toEqual({ ok: true, block: { id: 'b1' } });
		expect(onOk).toHaveBeenCalledOnce();
		expect(await ask(409, { detail: { code: 'item_full', block: { id: 'b1' } } }, onOk)).toEqual({ ok: false, error: 'full', block: { id: 'b1' } });
		expect(await ask(403, { detail: 'SAVE_REQUIRED: Save your account first' })).toEqual({ ok: false, error: 'save-required' });
		for (const status of [401, 403, 404]) expect(await ask(status, { detail: 'No' })).toEqual({ ok: false, error: 'gone' });
		for (const status of [422, 429, 500]) expect(await ask(status, null)).toEqual({ ok: false, error: 'server' });
		expect(onOk).toHaveBeenCalledOnce();
	});

	it('a request that is not JSON is refused quietly', async () => {
		const res = await proxyAnswer('/groups/g1', new Request('https://x/', { method: 'POST', body: 'hi' }), {}, fetch);
		expect(await res.json()).toEqual({ ok: false, error: 'server' });
	});
});
