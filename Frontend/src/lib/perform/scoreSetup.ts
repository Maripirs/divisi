// Which staves a piece shows in the performance view, and how: whatever its
// singer last chose for it in the player, or else what the player would have
// opened it with (`bootstrap()` in `routes/piece/[id]/+page.svelte`).

import type { MixPart, ParsedMIDI, VisualState } from '$lib/midi/types';
import { materializePartRecord, presetVisualStates } from '$lib/player/mixMath';
import type { PersistedSettings } from '$lib/player/persistence';
import type { PlayerDefaults } from '$lib/playerDefaults';

export function staffStatesFor(
	parsed: Pick<ParsedMIDI, 'parts'>,
	stored: Partial<PersistedSettings>,
	defaults: PlayerDefaults
): Record<MixPart, VisualState> {
	const { parts } = parsed;
	// Without a chosen part, "my part" is only a guess at Soprano.
	const knowsPart = stored.voicePart !== undefined || defaults.voicePartChosen;
	const displayMode = stored.displayMode ?? (knowsPart ? defaults.displayMode : 'flat');
	const voicePart = stored.voicePart ?? defaults.voicePart;
	if (displayMode === 'custom') {
		return materializePartRecord(parts, stored.visualStates ?? {}, defaults.mix.visualStates);
	}
	let subPart = stored.subPart ?? null;
	if (subPart !== null && !parts.some((part) => part.id === subPart)) subPart = null;
	if (stored.subPart === undefined && defaults.voiceDesk !== null) {
		subPart = parts.find((part) => part.base === voicePart && part.subIndex === defaults.voiceDesk)?.id ?? null;
	}
	const states = presetVisualStates(parts, displayMode, voicePart, subPart);
	// Nothing on the page at all (a solo view of a part this piece hasn't got)
	// is no use on stage: show everyone.
	return Object.values(states).some((state) => state !== 'off')
		? states
		: presetVisualStates(parts, 'flat', voicePart, null);
}
