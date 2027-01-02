import type { PageBlockOut } from '$lib/server/backendTypes';
import { BLOCK_TYPES } from './registry';

/** The blocks this version can show. An unknown type (from a newer one)
 * stays on the page, unseen. */
export function knownBlocks(blocks: PageBlockOut[]): PageBlockOut[] {
	return blocks.filter((block) => BLOCK_TYPES.has(block.type));
}

/** `ids` with `id` moved one place up (-1) or down (1) among `visible`.
 * `null` at either end. */
export function movedId(ids: string[], id: string, by: -1 | 1, visible = ids): string[] | null {
	const neighbor = visible[visible.indexOf(id) + by];
	if (!neighbor) return null;
	const order = ids.filter((other) => other !== id);
	order.splice(order.indexOf(neighbor) + (by === 1 ? 1 : 0), 0, id);
	return order;
}

/** Every block id, with `id` moved one *visible* place up (-1) or down (1).
 * Unknown blocks are included, since the Backend wants the full list, but
 * stepping past one isn't a move anyone would see. `null` at either end. */
export function movedOrder(blocks: PageBlockOut[], id: string, by: -1 | 1): string[] | null {
	const ids = (list: PageBlockOut[]) => list.map((block) => block.id);
	return movedId(ids(blocks), id, by, ids(knownBlocks(blocks)));
}
