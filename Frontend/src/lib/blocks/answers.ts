import { m } from '$lib/paraglide/messages';
import type { PageBlockOut } from '$lib/server/backendTypes';

/** People's answers to a block (a name on a sign-up, a vote): what a View
 * gets, and the requests behind it. Nothing here knows one type from
 * another. */

/** What the Backend lets this viewer see of a block's answers. `people` is
 * only there when the type shows names to them, and `id` only for admins. */
export interface BlockResponses {
	counts: Record<string, number>;
	mine: Record<string, unknown>;
	people?: Record<string, { name: string; id?: string }[]>;
}

export interface BlockAnswers extends Required<BlockResponses> {
	/** Admin view: show what only admins see, and let them remove people. */
	admin: boolean;
	/** False where the page is only there to read. */
	canAnswer: boolean;
	answer: (itemId: string, value?: Record<string, unknown>) => void;
	withdraw: (itemId: string) => void;
	remove: (responseId: string) => void;
}

/** Where a page's answers go: this app's own route for members or guests. */
export interface AnswerTarget {
	url: string;
	/** Guests only: their join code, for the "is this you?" check. */
	guestCode?: string;
}

export type AnswerChange =
	| { action: 'answer'; itemId: string; value?: Record<string, unknown> }
	| { action: 'withdraw'; itemId: string }
	| { action: 'remove'; responseId: string };

export type AnswerRequest = AnswerChange & {
	pageId: string;
	blockId: string;
	localId?: string;
	displayName?: string;
	claimUserId?: string;
};

/** `block` is the block as this viewer now sees it. `gone`: the item, the
 * page or the access to it isn't there any more. */
export type AnswerResult =
	| { ok: true; block: PageBlockOut }
	| { ok: false; error: 'full'; block: PageBlockOut }
	| { ok: false; error: 'save-required' | 'gone' | 'server' };

export async function sendAnswer(url: string, request: AnswerRequest): Promise<AnswerResult> {
	try {
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(request)
		});
		return (await res.json()) as AnswerResult;
	} catch {
		return { ok: false, error: 'server' };
	}
}

/** Blocks newer than the page data they came with, after an answer. Keyed by
 * the page data's own object, so it lasts across tab switches, and the next
 * load, which brings new objects, wins by itself. */
const newer = new WeakMap<PageBlockOut, PageBlockOut>();

export const latestBlock = (block: PageBlockOut): PageBlockOut => newer.get(block) ?? block;
export const rememberBlock = (block: PageBlockOut, now: PageBlockOut): void => void newer.set(block, now);

/** How many answers the Backend wants the admin to agree to lose first, when
 * that is why it refused an edit. */
export function answersAtStake(error: string): number | null {
	const match = /^CONFIRM_RESPONSES:(\d+)/.exec(error);
	return match ? Number(match[1]) : null;
}

/** A refused edit, in words. Most come as a sentence already. */
export function refusalText(error: string): string {
	const several = /^SEVERAL_ANSWERS:(\d+)/.exec(error);
	return several ? m.blocks_several_answers({ count: several[1] }) : error;
}
