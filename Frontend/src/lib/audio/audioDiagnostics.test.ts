import { describe, expect, it, vi } from 'vitest';

// Same reason as `playerDefaults.test.ts`: this standalone vitest config
// can't resolve SvelteKit's `$app/environment`. Every function under test
// takes its storage explicitly, so `browser: false` costs nothing here.
vi.mock('$app/environment', () => ({ browser: false }));
import {
	applyAudioDiagnosticsUrlFlags,
	DEFAULT_AUDIO_DIAGNOSTICS,
	diagnosticsFromUrl,
	isPhoneOrTablet,
	parseStoredDiagnostics,
	readAudioDiagnostics,
	resolveDirectOutput,
	writeAudioDiagnostics,
	type DeviceInfo,
	type DiagnosticsStorage
} from './audioDiagnostics';

function memoryStorage(initial: Record<string, string> = {}): DiagnosticsStorage & { data: Record<string, string> } {
	const data = { ...initial };
	return {
		data,
		getItem: (key) => (key in data ? data[key] : null),
		setItem: (key, value) => {
			data[key] = value;
		}
	};
}

const throwingStorage: DiagnosticsStorage = {
	getItem: () => {
		throw new Error('SecurityError');
	},
	setItem: () => {
		throw new Error('QuotaExceededError');
	}
};

const MAC_CHROME: DeviceInfo = {
	userAgent:
		'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
	platform: 'MacIntel',
	maxTouchPoints: 0
};
const WINDOWS: DeviceInfo = {
	userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
	platform: 'Win32',
	maxTouchPoints: 10
};
const IPHONE: DeviceInfo = {
	userAgent:
		'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
	platform: 'iPhone',
	maxTouchPoints: 5
};
// iPadOS Safari asks for the desktop site by default: a Mac user agent.
const IPAD_AS_MAC: DeviceInfo = {
	userAgent:
		'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
	platform: 'MacIntel',
	maxTouchPoints: 5
};
const ANDROID: DeviceInfo = {
	userAgent:
		'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
	platform: 'Linux armv8l',
	maxTouchPoints: 5
};

describe('isPhoneOrTablet', () => {
	it('knows phones and tablets, including an iPad that says it is a Mac', () => {
		expect(isPhoneOrTablet(IPHONE)).toBe(true);
		expect(isPhoneOrTablet(IPAD_AS_MAC)).toBe(true);
		expect(isPhoneOrTablet(ANDROID)).toBe(true);
	});

	it('treats desktops as desktops, even a touchscreen laptop', () => {
		expect(isPhoneOrTablet(MAC_CHROME)).toBe(false);
		expect(isPhoneOrTablet(WINDOWS)).toBe(false);
	});
});

describe('resolveDirectOutput', () => {
	it('defaults to direct on desktops and the bridge on phones and tablets', () => {
		expect(resolveDirectOutput(DEFAULT_AUDIO_DIAGNOSTICS, MAC_CHROME)).toBe(true);
		expect(resolveDirectOutput(DEFAULT_AUDIO_DIAGNOSTICS, WINDOWS)).toBe(true);
		expect(resolveDirectOutput(DEFAULT_AUDIO_DIAGNOSTICS, IPHONE)).toBe(false);
		expect(resolveDirectOutput(DEFAULT_AUDIO_DIAGNOSTICS, IPAD_AS_MAC)).toBe(false);
		expect(resolveDirectOutput(DEFAULT_AUDIO_DIAGNOSTICS, ANDROID)).toBe(false);
	});

	it('lets an explicit choice win over the device', () => {
		expect(resolveDirectOutput({ latencyPlayback: false, directOutput: false }, MAC_CHROME)).toBe(false);
		expect(resolveDirectOutput({ latencyPlayback: false, directOutput: true }, IPHONE)).toBe(true);
	});

	it('keeps the bridge when there is no device to ask', () => {
		expect(resolveDirectOutput(DEFAULT_AUDIO_DIAGNOSTICS, null)).toBe(false);
	});
});

describe('diagnosticsFromUrl', () => {
	it('reads each flag', () => {
		expect(diagnosticsFromUrl(new URLSearchParams('latency=playback'), DEFAULT_AUDIO_DIAGNOSTICS)).toEqual({
			latencyPlayback: true,
			directOutput: null
		});
		expect(diagnosticsFromUrl(new URLSearchParams('audio=direct'), DEFAULT_AUDIO_DIAGNOSTICS)).toEqual({
			latencyPlayback: false,
			directOutput: true
		});
	});

	it('turns flags back off and leaves the other setting alone', () => {
		const current = { latencyPlayback: true, directOutput: true };
		expect(diagnosticsFromUrl(new URLSearchParams('latency=default'), current)).toEqual({
			latencyPlayback: false,
			directOutput: true
		});
		expect(diagnosticsFromUrl(new URLSearchParams('audio=bridge'), current)).toEqual({
			latencyPlayback: true,
			directOutput: false
		});
		expect(diagnosticsFromUrl(new URLSearchParams('audio=auto'), current)).toEqual({
			latencyPlayback: true,
			directOutput: null
		});
	});

	it('applies both flags together', () => {
		expect(
			diagnosticsFromUrl(new URLSearchParams('?latency=playback&audio=direct'), DEFAULT_AUDIO_DIAGNOSTICS)
		).toEqual({ latencyPlayback: true, directOutput: true });
	});

	it('returns null when there is nothing recognized to apply', () => {
		expect(diagnosticsFromUrl(new URLSearchParams(''), DEFAULT_AUDIO_DIAGNOSTICS)).toBeNull();
		expect(diagnosticsFromUrl(new URLSearchParams('code=ABC&audio=loud&latency='), DEFAULT_AUDIO_DIAGNOSTICS)).toBeNull();
	});
});

describe('parseStoredDiagnostics', () => {
	it('falls back to defaults for missing, corrupt or wrongly typed values', () => {
		expect(parseStoredDiagnostics(null)).toEqual(DEFAULT_AUDIO_DIAGNOSTICS);
		expect(parseStoredDiagnostics('{not json')).toEqual(DEFAULT_AUDIO_DIAGNOSTICS);
		expect(parseStoredDiagnostics('null')).toEqual(DEFAULT_AUDIO_DIAGNOSTICS);
		expect(parseStoredDiagnostics(JSON.stringify({ latencyPlayback: 'yes', directOutput: true }))).toEqual({
			latencyPlayback: false,
			directOutput: true
		});
	});
});

describe('storage persistence', () => {
	it('round-trips through storage', () => {
		const storage = memoryStorage();
		writeAudioDiagnostics({ latencyPlayback: true, directOutput: false }, storage);
		expect(readAudioDiagnostics(storage)).toEqual({ latencyPlayback: true, directOutput: false });
	});

	it('writes URL flags to storage so they stick across page loads', () => {
		const storage = memoryStorage();
		expect(applyAudioDiagnosticsUrlFlags(new URLSearchParams('audio=direct'), storage)).toEqual({
			latencyPlayback: false,
			directOutput: true
		});
		// A later page load with no flags keeps what the first one stored.
		expect(applyAudioDiagnosticsUrlFlags(new URLSearchParams(''), storage)).toEqual({
			latencyPlayback: false,
			directOutput: true
		});
		expect(readAudioDiagnostics(storage)).toEqual({ latencyPlayback: false, directOutput: true });
	});

	it('does not write when the URL has no flags', () => {
		const storage = memoryStorage();
		const setItem = vi.spyOn(storage, 'setItem');
		applyAudioDiagnosticsUrlFlags(new URLSearchParams('code=ABC'), storage);
		expect(setItem).not.toHaveBeenCalled();
	});

	it('survives storage that throws, still honoring the URL for this load', () => {
		expect(readAudioDiagnostics(throwingStorage)).toEqual(DEFAULT_AUDIO_DIAGNOSTICS);
		expect(() => writeAudioDiagnostics({ latencyPlayback: true, directOutput: true }, throwingStorage)).not.toThrow();
		expect(applyAudioDiagnosticsUrlFlags(new URLSearchParams('latency=playback'), throwingStorage)).toEqual({
			latencyPlayback: true,
			directOutput: null
		});
	});

	it('treats no storage at all (server side) as defaults', () => {
		expect(readAudioDiagnostics(null)).toEqual(DEFAULT_AUDIO_DIAGNOSTICS);
		expect(applyAudioDiagnosticsUrlFlags(new URLSearchParams('audio=direct'), null)).toEqual({
			latencyPlayback: false,
			directOutput: true
		});
	});
});
