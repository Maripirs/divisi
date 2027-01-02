import { newLocalId } from '$lib/localProfile';
import { m } from '$lib/paraglide/messages';
import type { BlockType } from '../types';
import SignupEditor from './SignupEditor.svelte';
import SignupView from './SignupView.svelte';

export interface SignupItem {
	/** Made up once, when the item is added. People's names are stored
	 * against it, so rewording the item keeps them. */
	id: string;
	text: string;
	/** How many people fit, `null` for no limit. */
	limit: number | null;
}

export interface SignupConfig {
	title: string;
	items: SignupItem[];
}

export const newItem = (): SignupItem => ({ id: newLocalId(), text: '', limit: null });

export const signup: BlockType<SignupConfig> = {
	label: m.blocks_signup_label,
	description: m.blocks_signup_desc,
	icon: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M19 8v6M16 11h6',
	emptyConfig: () => ({ title: '', items: [newItem()] }),
	View: SignupView,
	Editor: SignupEditor
};
