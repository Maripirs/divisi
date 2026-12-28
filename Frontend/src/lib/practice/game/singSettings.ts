// The sing game's settings: what is kept between visits, and what the
// settings panel (`SingSettings.svelte`) needs from the game to show and
// change them. The game hands the panel to its host, so the piece page's
// Practice Setup shows it in Sing mode.

import { clampZoom } from '$lib/actions/pinchZoom';
import type { BarRange } from './practiceLoop';

const SETTINGS_KEY = 'divisi:sing-settings';

export const STRICTNESS = {
	easy: { toleranceCents: 50, amberCents: 80 },
	normal: { toleranceCents: 35, amberCents: 60 },
	hard: { toleranceCents: 20, amberCents: 40 }
} as const;
export type Strictness = keyof typeof STRICTNESS;
export const PLAYHEAD_MS = { min: -500, max: 300 } as const;
export const COUNT_INS = ['off', 'start', 'always'] as const;
export type CountInWhen = (typeof COUNT_INS)[number];

export interface Settings {
	guide: number;
	others: number;
	strictness: Strictness;
	/** When a bar is counted in: never, only from the top, or every time. */
	countIn: CountInWhen;
	anyOctave: boolean;
	/** Extra delay on top of the estimated latency, ms. */
	timingMs: number;
	/** How far the stage's playhead runs ahead of the player's clock, ms. */
	playheadMs: number;
	zoom: number;
}
// The singer hears their own part as loud as the others, as on the piece
// page; the mic's echo cancellation (`createSingAlongTracker`) keeps a
// speaker's guide from being scored as sung, and the slider can still
// take it away.
const DEFAULTS: Settings = { guide: 0.6, others: 0.6, strictness: 'normal', countIn: 'off', anyOctave: true, timingMs: 0, playheadMs: -300, zoom: 1 };

export function storedSettings(): Settings {
	try {
		const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') ?? {};
		const number = (value: unknown, low: number, high: number, fallback: number) =>
			typeof value === 'number' && value >= low && value <= high ? value : fallback;
		return {
			guide: number(stored.guide, 0, 1, DEFAULTS.guide),
			others: number(stored.others, 0, 1, DEFAULTS.others),
			strictness: stored.strictness in STRICTNESS ? stored.strictness : DEFAULTS.strictness,
			countIn: COUNT_INS.includes(stored.countIn) ? stored.countIn : DEFAULTS.countIn,
			anyOctave: typeof stored.anyOctave === 'boolean' ? stored.anyOctave : DEFAULTS.anyOctave,
			timingMs: number(stored.timingMs, -200, 400, DEFAULTS.timingMs),
			playheadMs: number(stored.playheadMs, PLAYHEAD_MS.min, PLAYHEAD_MS.max, DEFAULTS.playheadMs),
			zoom: clampZoom(number(stored.zoom, 0, 10, DEFAULTS.zoom))
		};
	} catch {
		return DEFAULTS;
	}
}

export function saveSettings(settings: Settings) {
	try {
		localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
	} catch {
		// Private browsing: settings last for this visit.
	}
}

/** The game, as its settings panel sees it. Read live: the game backs each
 * field with its own state. */
export interface SingSettingsPanel {
	readonly settings: Settings;
	/** Bar starts are known: the loop can be chosen. */
	readonly ready: boolean;
	readonly barNumbers: readonly string[];
	readonly loop: BarRange | null;
	readonly suggestion: BarRange | null;
	/** The bars the loop controls show while no loop is on. */
	readonly loopRange: BarRange;
	barsLabel(range: BarRange): string;
	setLoop(range: BarRange | null): void;
	/** Changes settings, pausing a run first. */
	change(change: Partial<Settings>): void;
	setTiming(ms: number): void;
	/** Moves the playhead against the music; a run keeps going. */
	setPlayhead(ms: number): void;
	readonly mic: 'prompt' | 'requesting' | 'listening' | 'denied' | 'unavailable';
	readonly testing: boolean;
	/** The mic's loudness, 0 to 1. */
	readonly meter: number;
	readonly heardNote: { name: string; cents: number } | null;
	testMic(on: boolean): void;
}
