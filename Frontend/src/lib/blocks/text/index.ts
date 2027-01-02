import { m } from '$lib/paraglide/messages';
import type { BlockType } from '../types';
import TextEditor from './TextEditor.svelte';
import TextView from './TextView.svelte';

export interface TextConfig {
	/** The Markdown subset `richText.ts` reads. */
	text: string;
}

export const text: BlockType<TextConfig> = {
	label: m.blocks_text_label,
	description: m.blocks_text_desc,
	icon: 'M4 6h16M4 11h16M4 16h10',
	emptyConfig: () => ({ text: '' }),
	View: TextView,
	Editor: TextEditor
};
