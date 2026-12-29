// The Settings drawer's Advanced section: per-device calibration and audio
// options, kept in two places (`audioDiagnostics` for the player's route and
// buffer, the Sing settings for the Visual delay and timing). Reset puts
// both back to this device's defaults.

import { DEFAULT_AUDIO_DIAGNOSTICS, setAudioDiagnostics } from '$lib/audio/audioDiagnostics';
import { resetSingCalibration } from '$lib/practice/game/singSettings';

const OPEN_KEY = 'divisi:settings-advanced-open';

export function resetAdvancedSettings(): void {
	setAudioDiagnostics(DEFAULT_AUDIO_DIAGNOSTICS);
	resetSingCalibration();
}

/** Whether the section was left open on this device. Folded by default. */
export function advancedOpen(): boolean {
	try {
		return localStorage.getItem(OPEN_KEY) === '1';
	} catch {
		return false;
	}
}

export function setAdvancedOpen(open: boolean): void {
	try {
		if (open) localStorage.setItem(OPEN_KEY, '1');
		else localStorage.removeItem(OPEN_KEY);
	} catch {
		// Storage blocked: folded again next time.
	}
}
