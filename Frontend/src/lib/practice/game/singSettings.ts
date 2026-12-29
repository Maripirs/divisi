// The sing game's settings: what is kept between visits, and what the
// settings panel (`SingSettings.svelte`) needs from the game to show and
// change them. The game hands the panel to its host, so the piece page's
// Practice Setup shows it in Sing mode.

import { writable } from 'svelte/store';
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
/** The Playhead default, by how the player reaches the speakers. Measured by
 * ear on Mac speakers: the `<audio>` bridge (`MidiPlayer`) lands about
 * 300 ms after the synth plays, which the reported output latency misses;
 * direct output has no such lag. */
export function defaultPlayheadMs(directOutput: boolean): number {
	return directOutput ? 0 : -300;
}
/** The Playhead default for every route until 2026-12-28, so a desktop that
 * saved Sing settings before then has it stored without anyone choosing it.
 * On direct output it reads as not set. */
const OLD_PLAYHEAD_DEFAULT_MS = -300;
export const TIMING_MS = { min: -200, max: 400 } as const;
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
const DEFAULTS: Omit<Settings, 'playheadMs'> = { guide: 0.6, others: 0.6, strictness: 'normal', countIn: 'off', anyOctave: true, timingMs: 0, zoom: 1 };

/** The settings kept in `raw` (the stored JSON), with the defaults for what
 * is missing or invalid. `directOutput`: the player's route, which picks
 * the Playhead default. */
export function parseSettings(raw: string | null, directOutput: boolean): Settings {
	const defaults: Settings = { ...DEFAULTS, playheadMs: defaultPlayheadMs(directOutput) };
	try {
		const stored = JSON.parse(raw ?? '{}') ?? {};
		const number = (value: unknown, low: number, high: number, fallback: number) =>
			typeof value === 'number' && value >= low && value <= high ? value : fallback;
		return {
			guide: number(stored.guide, 0, 1, defaults.guide),
			others: number(stored.others, 0, 1, defaults.others),
			strictness: stored.strictness in STRICTNESS ? stored.strictness : defaults.strictness,
			countIn: COUNT_INS.includes(stored.countIn) ? stored.countIn : defaults.countIn,
			anyOctave: typeof stored.anyOctave === 'boolean' ? stored.anyOctave : defaults.anyOctave,
			...resolveCalibration(calibrationOf(stored), directOutput),
			zoom: clampZoom(number(stored.zoom, 0, 10, defaults.zoom))
		};
	} catch {
		return defaults;
	}
}

/** What `saveSettings` keeps: everything, but the Playhead only once it
 * differs from the route's default, so moving to the other route (a phone,
 * the Advanced audio route) still gets that route's own default. */
export function settingsToStore(settings: Settings, directOutput: boolean): string {
	const { playheadMs, ...rest } = settings;
	return JSON.stringify(playheadMs === defaultPlayheadMs(directOutput) ? rest : settings);
}

/** The per-device calibration the Settings drawer's Advanced section edits
 * (Visual delay and Sing timing). Kept in the same stored JSON as the rest,
 * so the game and the drawer always agree. `null`: not set, so the default. */
export interface SingCalibration {
	timingMs: number | null;
	playheadMs: number | null;
}

/** The calibration in a parsed stored object; out of range reads as not set. */
function calibrationOf(stored: Record<string, unknown> | null): SingCalibration {
	const number = (value: unknown, low: number, high: number) =>
		typeof value === 'number' && value >= low && value <= high ? value : null;
	return {
		timingMs: number(stored?.timingMs, TIMING_MS.min, TIMING_MS.max),
		playheadMs: number(stored?.playheadMs, PLAYHEAD_MS.min, PLAYHEAD_MS.max)
	};
}

function parseObject(raw: string | null): Record<string, unknown> {
	try {
		const parsed = JSON.parse(raw ?? '{}');
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

export function parseCalibration(raw: string | null): SingCalibration {
	return calibrationOf(parseObject(raw));
}

/** The values the game uses: what is set, else the defaults for `directOutput`'s
 * route. A Playhead of exactly the old universal default counts as not set
 * on direct output (`OLD_PLAYHEAD_DEFAULT_MS`). */
export function resolveCalibration(
	calibration: SingCalibration,
	directOutput: boolean
): Pick<Settings, 'timingMs' | 'playheadMs'> {
	const playheadMs =
		calibration.playheadMs === null || (directOutput && calibration.playheadMs === OLD_PLAYHEAD_DEFAULT_MS)
			? defaultPlayheadMs(directOutput)
			: calibration.playheadMs;
	return { timingMs: calibration.timingMs ?? DEFAULTS.timingMs, playheadMs };
}

/** `raw` (the stored JSON) with `change` applied and every other setting
 * kept. A value that is `null`, or equals its default for `directOutput`'s
 * route, is dropped, so it goes back to following the default. */
export function calibrationToStore(
	raw: string | null,
	change: Partial<SingCalibration>,
	directOutput: boolean
): string {
	const stored = parseObject(raw);
	const defaults = resolveCalibration({ timingMs: null, playheadMs: null }, directOutput);
	for (const key of ['timingMs', 'playheadMs'] as const) {
		if (!(key in change)) continue;
		const value = change[key];
		if (value === null || value === undefined || value === defaults[key]) delete stored[key];
		else stored[key] = value;
	}
	return JSON.stringify(stored);
}

function readRaw(): string | null {
	try {
		return localStorage.getItem(SETTINGS_KEY);
	} catch {
		return null;
	}
}

function writeRaw(json: string) {
	try {
		localStorage.setItem(SETTINGS_KEY, json);
	} catch {
		// Private browsing: settings last for this visit.
	}
}

/** The stored calibration, live: the game follows it while the Settings
 * drawer changes it, and the drawer follows the game's own saves. */
export const singCalibration = writable<SingCalibration>(parseCalibration(readRaw()));

/** Changes the calibration from outside the game (the Settings drawer).
 * `directOutput`: the route the next player will use. */
export function setSingCalibration(change: Partial<SingCalibration>, directOutput: boolean) {
	const json = calibrationToStore(readRaw(), change, directOutput);
	writeRaw(json);
	singCalibration.set(parseCalibration(json));
}

/** Back to the defaults for this device; the other Sing settings stay. */
export function resetSingCalibration() {
	setSingCalibration({ timingMs: null, playheadMs: null }, false);
}

export function storedSettings(directOutput: boolean): Settings {
	try {
		return parseSettings(localStorage.getItem(SETTINGS_KEY), directOutput);
	} catch {
		return parseSettings(null, directOutput);
	}
}

export function saveSettings(settings: Settings, directOutput: boolean) {
	const json = settingsToStore(settings, directOutput);
	writeRaw(json);
	singCalibration.set(parseCalibration(json));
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
	readonly mic: 'prompt' | 'requesting' | 'listening' | 'denied' | 'unavailable';
	readonly testing: boolean;
	/** The mic's loudness, 0 to 1. */
	readonly meter: number;
	readonly heardNote: { name: string; cents: number } | null;
	testMic(on: boolean): void;
}
