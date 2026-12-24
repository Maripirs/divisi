// How a singer last had the performance view set up, on this device.

export type PerformSurface = 'pdf' | 'score';

/** Per piece. */
export interface PiecePrefs {
	surface?: PerformSurface;
	pdfZoom?: number;
	scoreZoom?: number;
}

const pieceKey = (pieceId: string) => `divisi:perform:${pieceId}`;
const DIRECTOR_KEY = 'divisi:perform-director';

export function loadPiecePrefs(pieceId: string): PiecePrefs {
	try {
		return (JSON.parse(localStorage.getItem(pieceKey(pieceId)) ?? '{}') as PiecePrefs | null) ?? {};
	} catch {
		return {};
	}
}

export function savePiecePrefs(pieceId: string, prefs: PiecePrefs): void {
	try {
		localStorage.setItem(pieceKey(pieceId), JSON.stringify(prefs));
	} catch {
		// Storage blocked or full: holds for this visit only.
	}
}

export function loadShowDirector(): boolean {
	try {
		return localStorage.getItem(DIRECTOR_KEY) === 'true';
	} catch {
		return false;
	}
}

export function saveShowDirector(value: boolean): void {
	try {
		localStorage.setItem(DIRECTOR_KEY, String(value));
	} catch {
		// As above.
	}
}
