import { newLocalId } from '$lib/localProfile';
import { m } from '$lib/paraglide/messages';
import type { BlockType } from '../types';
import PollEditor from './PollEditor.svelte';
import PollView from './PollView.svelte';

export interface PollOption {
	/** Made up once, when the option is added. Votes are stored against it,
	 * so rewording the option keeps them. */
	id: string;
	text: string;
}

export interface PollConfig {
	question: string;
	/** Whether one person can pick several options. */
	multiple: boolean;
	options: PollOption[];
}

export const newOption = (): PollOption => ({ id: newLocalId(), text: '' });

export const poll: BlockType<PollConfig> = {
	label: m.blocks_poll_label,
	description: m.blocks_poll_desc,
	icon: 'M5 20V10M12 20V4M19 20v-7',
	emptyConfig: () => ({ question: '', multiple: false, options: [newOption(), newOption()] }),
	View: PollView,
	Editor: PollEditor
};
