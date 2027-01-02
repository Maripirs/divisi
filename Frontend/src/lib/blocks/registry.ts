import { checklist } from './checklist';
import { poll } from './poll';
import { signup } from './signup';
import { text } from './text';
import type { BlockType } from './types';

/** Every block type, keyed by the Backend's `type` string, in the order the
 * Add block menu lists them. Adding one: write its folder here and its
 * module in `Backend/app/blocks`, then list it in both registries. */
export const BLOCK_TYPES = new Map<string, BlockType<any>>([
	['text', text],
	['checklist', checklist],
	['signup', signup],
	['poll', poll]
]);
