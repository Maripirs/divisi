import type { Component } from 'svelte';
import type { BlockAnswers } from './answers';

/** What a block's View gets, wherever it shows: member, guest or editor. */
export interface BlockViewProps<C> {
	config: C;
	groupId: string;
	blockId: string;
	/** People's answers and how to change them. Types nobody answers ignore
	 * it. */
	answers: BlockAnswers;
}

/** A block's Editor only edits `config` (bound) in place. The form around
 * it, saving, and the Backend's refusals are the page editor's job. */
export interface BlockEditorProps<C> {
	config: C;
}

/** One block type, as the page and the Add block menu see it. The Backend's
 * half, which validates `C`, is `Backend/app/blocks/<type>.py`. */
export interface BlockType<C> {
	label: () => string;
	description: () => string;
	/** SVG path data, drawn as a 24x24 outline. */
	icon: string;
	/** What the editor starts from for a new block. */
	emptyConfig: () => C;
	View: Component<BlockViewProps<C>>;
	Editor: Component<BlockEditorProps<C>, Record<string, never>, 'config'>;
}
