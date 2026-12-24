// The admin view's "Show only active pages" option (see `computeGroupTabs`'s
// `onlyActivePages`), remembered per browser, per group. Purely a display
// preference for the admin's own tab strip, so it lives in localStorage
// rather than on the Backend; nothing else reads it.
//
// Every read/write is guarded: storage can be missing (SSR), blocked, or
// throw (private mode, full quota). Any failure reads as "off", which is
// today's show-everything admin strip, so the page always renders fine
// without it.

function storageKey(groupId: string): string {
	return `divisi:adminOnlyActivePages:${groupId}`;
}

export function readOnlyActivePages(groupId: string): boolean {
	try {
		if (typeof localStorage === 'undefined') return false;
		return localStorage.getItem(storageKey(groupId)) === '1';
	} catch {
		return false;
	}
}

export function writeOnlyActivePages(groupId: string, on: boolean): void {
	try {
		if (typeof localStorage === 'undefined') return;
		if (on) localStorage.setItem(storageKey(groupId), '1');
		else localStorage.removeItem(storageKey(groupId));
	} catch {
		// Not remembered this time; the toggle itself still applies.
	}
}
