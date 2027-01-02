import { json } from '@sveltejs/kit';
import { PUBLIC_API_BASE_URL } from '$env/static/public';
import type { AnswerRequest, AnswerResult } from '$lib/blocks/answers';

/** The Backend call an `AnswerRequest` stands for, under `root`
 * (`/groups/{id}` or `/guest/{code}`), or `null` if it makes no sense. */
export function answerCall(root: string, request: AnswerRequest): { path: string; init: RequestInit } | null {
	const { pageId, blockId } = request;
	const id = request.action === 'remove' ? request.responseId : request.itemId;
	if (![pageId, blockId, id].every((part) => typeof part === 'string' && part !== '')) return null;
	const block = `${root}/custom-pages/${encodeURIComponent(pageId)}/blocks/${encodeURIComponent(blockId)}`;
	const item = `${block}/items/${encodeURIComponent(id)}/response`;
	if (request.action === 'remove') {
		return { path: `${block}/responses/${encodeURIComponent(id)}`, init: { method: 'DELETE' } };
	}
	if (request.action === 'withdraw') {
		const query = request.localId ? `?local_id=${encodeURIComponent(request.localId)}` : '';
		return { path: item + query, init: { method: 'DELETE' } };
	}
	if (request.action !== 'answer') return null;
	const body = {
		value: request.value ?? {},
		local_id: request.localId,
		display_name: request.displayName,
		claim_user_id: request.claimUserId
	};
	return { path: item, init: { method: 'PUT', body: JSON.stringify(body) } };
}

/** Runs it and always answers 200 with an `AnswerResult`, like the other
 * `/join/...` proxies, so the page reads a verdict rather than a status.
 * `onOk` sees the Backend's response first (its cookies). */
export async function proxyAnswer(
	root: string,
	request: Request,
	headers: Record<string, string>,
	fetchFn: typeof fetch,
	onOk?: (res: Response) => void
): Promise<Response> {
	const verdict = (result: AnswerResult) => json(result);
	try {
		const call = answerCall(root, (await request.json()) as AnswerRequest);
		if (!call) return verdict({ ok: false, error: 'server' });
		const res = await fetchFn(`${PUBLIC_API_BASE_URL}${call.path}`, {
			...call.init,
			headers: { 'Content-Type': 'application/json', ...headers },
			signal: AbortSignal.timeout(20_000)
		});
		if (res.ok) {
			onOk?.(res);
			return verdict({ ok: true, block: await res.json() });
		}
		const detail = ((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
		if (res.status === 409 && typeof detail === 'object' && detail !== null && 'block' in detail) {
			return verdict({ ok: false, error: 'full', block: (detail as Extract<AnswerResult, { error: 'full' }>).block });
		}
		if (res.status === 403 && typeof detail === 'string' && detail.startsWith('SAVE_REQUIRED:')) {
			return verdict({ ok: false, error: 'save-required' });
		}
		return verdict({ ok: false, error: [401, 403, 404].includes(res.status) ? 'gone' : 'server' });
	} catch {
		return verdict({ ok: false, error: 'server' });
	}
}
