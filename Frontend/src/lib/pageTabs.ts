/** Tab keys of custom pages (M9), next to the built-in tab keys each side
 * has its own list of (`groupTabs.ts`, `joinTabs.ts`). Pure: `cleanUrls.ts`
 * and so the universal `reroute` hook import it. */

/** `page:<slug>`, so a page can never be mistaken for a built-in tab. */
export type CustomTabKey = `page:${string}`;

const PREFIX = 'page:';

export function customTabKey(slug: string): CustomTabKey {
	return `${PREFIX}${slug}`;
}

/** The slug in a custom page's tab key, `null` for a built-in tab. */
export function customTabSlug(key: string): string | null {
	return key.startsWith(PREFIX) ? key.slice(PREFIX.length) : null;
}

/** The tab a URL asks for: a built-in key or a page's slug, as `?tab=` and
 * the clean URL's second segment spell them. The Backend keeps page slugs
 * off every built-in key. `undefined` when this viewer has no such tab. */
export function findRequestedTab<K extends string>(requested: string | null, visible: readonly K[]): K | undefined {
	if (requested === null) return undefined;
	return (
		visible.find((key) => key === requested) ?? visible.find((key) => key === customTabKey(requested.toLowerCase()))
	);
}
