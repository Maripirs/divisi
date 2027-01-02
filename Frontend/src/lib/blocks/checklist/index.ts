import { newLocalId } from '$lib/localProfile';
import { m } from '$lib/paraglide/messages';
import type { BlockType } from '../types';
import ChecklistEditor from './ChecklistEditor.svelte';
import ChecklistView from './ChecklistView.svelte';

export interface ChecklistItem {
	/** Made up once, when the item is added. Ticks are stored against it, so
	 * rewording the item keeps them. */
	id: string;
	text: string;
}

export interface ChecklistConfig {
	title: string;
	items: ChecklistItem[];
}

export const newItem = (): ChecklistItem => ({ id: newLocalId(), text: '' });

export const checklist: BlockType<ChecklistConfig> = {
	label: m.blocks_checklist_label,
	description: m.blocks_checklist_desc,
	icon: 'M3 6l2 2 3-4M3 17l2 2 3-4M12 6h9M12 17h9',
	emptyConfig: () => ({ title: '', items: [newItem()] }),
	View: ChecklistView,
	Editor: ChecklistEditor
};
