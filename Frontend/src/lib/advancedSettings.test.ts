import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

// `audioDiagnostics` reads `$app/environment`, which this standalone
// vitest config can't resolve; `browser: true` with a Map-backed storage
// shim lets reset write through as it does in the app.
vi.mock('$app/environment', () => ({ browser: true }));

const data = new Map<string, string>();
const storage = {
	getItem: (k: string) => data.get(k) ?? null,
	setItem: (k: string, v: string) => void data.set(k, v),
	removeItem: (k: string) => void data.delete(k),
	clear: () => data.clear(),
	key: (i: number) => [...data.keys()][i] ?? null,
	get length() {
		return data.size;
	}
} as Storage;
globalThis.localStorage = storage;
(globalThis as { window?: unknown }).window = { localStorage: storage };

const { advancedOpen, resetAdvancedSettings, setAdvancedOpen } = await import('./advancedSettings');
const { audioDiagnostics, setAudioDiagnostics, DEFAULT_AUDIO_DIAGNOSTICS } = await import('$lib/audio/audioDiagnostics');
const { setSingCalibration, singCalibration } = await import('$lib/practice/game/singSettings');

beforeEach(() => data.clear());

describe('Advanced settings', () => {
	it('resets the route, buffer, Visual delay and timing, and nothing else', () => {
		localStorage.setItem('divisi:sing-settings', JSON.stringify({ guide: 0.2, countIn: 'start' }));
		setAudioDiagnostics({ directOutput: false, latencyPlayback: true });
		setSingCalibration({ playheadMs: -120, timingMs: 50 }, true);
		expect(get(singCalibration)).toEqual({ playheadMs: -120, timingMs: 50 });

		resetAdvancedSettings();

		expect(get(audioDiagnostics)).toEqual(DEFAULT_AUDIO_DIAGNOSTICS);
		expect(JSON.parse(localStorage.getItem('divisi.audioDiagnostics')!)).toEqual({ directOutput: null, latencyPlayback: false });
		expect(get(singCalibration)).toEqual({ playheadMs: null, timingMs: null });
		expect(JSON.parse(localStorage.getItem('divisi:sing-settings')!)).toEqual({ guide: 0.2, countIn: 'start' });
	});

	it('remembers whether the section is open, folded by default', () => {
		expect(advancedOpen()).toBe(false);
		setAdvancedOpen(true);
		expect(advancedOpen()).toBe(true);
		setAdvancedOpen(false);
		expect(advancedOpen()).toBe(false);
	});
});
