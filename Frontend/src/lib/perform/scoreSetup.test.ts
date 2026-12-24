import { describe, expect, it, vi } from 'vitest';
import type { ParsedMIDI } from '$lib/midi/types';
import { DEFAULT_PLAYER_DEFAULTS, type PlayerDefaults } from '$lib/playerDefaults';
import { staffStatesFor } from './scoreSetup';

vi.mock('$app/environment', () => ({ browser: false }));

const parts = [
	{ id: 'soprano-1', base: 'soprano', subIndex: 1 },
	{ id: 'soprano-2', base: 'soprano', subIndex: 2 },
	{ id: 'alto', base: 'alto' }
] as unknown as ParsedMIDI['parts'];
const defaults = (extra: Partial<PlayerDefaults> = {}): PlayerDefaults => ({
	...DEFAULT_PLAYER_DEFAULTS,
	voicePartChosen: true,
	...extra
});

describe('staffStatesFor', () => {
	it('uses the account defaults for a piece never opened', () => {
		expect(staffStatesFor({ parts }, {}, defaults({ displayMode: 'highlighted', voicePart: 'alto' }))).toEqual({
			'soprano-1': 'muted',
			'soprano-2': 'muted',
			alto: 'active'
		});
		expect(staffStatesFor({ parts }, {}, defaults({ voiceDesk: 2 }))).toMatchObject({
			'soprano-1': 'off',
			'soprano-2': 'active'
		});
	});

	it('shows everyone until the singer has said what they sing', () => {
		const states = staffStatesFor({ parts }, {}, defaults({ voicePartChosen: false }));
		expect(new Set(Object.values(states))).toEqual(new Set(['active']));
	});

	it('prefers what was last chosen for the piece', () => {
		const states = staffStatesFor({ parts }, { displayMode: 'solo', voicePart: 'soprano', subPart: null }, defaults({ voiceDesk: 2 }));
		expect(states).toEqual({ 'soprano-1': 'active', 'soprano-2': 'active', alto: 'off' });
	});

	it('ignores a desk the piece no longer has', () => {
		const states = staffStatesFor({ parts }, { displayMode: 'solo', voicePart: 'soprano', subPart: 'soprano-9' }, defaults());
		expect(states['soprano-1']).toBe('active');
	});

	it('shows everyone rather than an empty page', () => {
		const states = staffStatesFor({ parts }, { displayMode: 'solo', voicePart: 'bass', subPart: null }, defaults());
		expect(new Set(Object.values(states))).toEqual(new Set(['active']));
	});
});
