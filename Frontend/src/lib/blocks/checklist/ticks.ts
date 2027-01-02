/** Checklist ticks: kept in this browser only, one entry per block holding
 * the ticked item ids. Storage can be missing, blocked or full at any
 * moment, so every access is guarded and a failed write is reported: the
 * list then still works, for this visit. */

const keyFor = (groupId: string, blockId: string) => `divisi:ticks:${groupId}:${blockId}`;

export function readTicks(groupId: string, blockId: string): Set<string> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(keyFor(groupId, blockId)) ?? '[]');
		return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
	} catch {
		return new Set();
	}
}

/** Whether the ticks were actually stored. */
export function saveTicks(groupId: string, blockId: string, ticks: ReadonlySet<string>): boolean {
	try {
		if (ticks.size > 0) localStorage.setItem(keyFor(groupId, blockId), JSON.stringify([...ticks]));
		else localStorage.removeItem(keyFor(groupId, blockId));
		return true;
	} catch {
		return false;
	}
}
