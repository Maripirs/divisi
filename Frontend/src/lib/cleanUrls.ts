import type { BuiltinTabKey } from '../routes/groups/[id]/groupTabs';
import type { GuestBuiltinTabKey } from '../routes/join/[code]/joinTabs';

/** Clean URLs: a group's optional nickname (`/sfcc`), its tab deep links
 * (`/sfcc/carpool`), and its pieces' short names (`/sfcc/der-abend`).
 *
 * The Backend owns every rule about which nicknames and slugs are allowed
 * (`Backend/app/services/clean_urls.py`); this module only needs to know
 * what a clean path *looks like*, so `src/hooks.ts`'s `reroute` can tell
 * one apart from the app's own routes without a Backend round trip, plus
 * the one tab-segment mapping and the link builders. Pure, so it's safe to
 * import from the universal `reroute` hook. */

/** Every first path segment the app itself serves: each directory in
 * `src/routes`, the `static/` entries, SvelteKit's `_app`, and the `/es`
 * locale prefix. A path starting with one of these is never a nickname, so
 * `reroute` skips it with no lookup (a unit test keeps this in step with
 * `src/routes` and `static/`). The Backend reserves all of these too. */
export const APP_TOP_LEVEL_SEGMENTS: ReadonlySet<string> = new Set([
	'api',
	'demo-preview',
	'forgot-password',
	'groups',
	'home',
	'join',
	'login',
	'logout',
	'perform',
	'piece',
	'reset-password',
	'settings',
	'welcome',
	'_app',
	'favicon.ico',
	'robots.txt',
	'fixtures',
	'soundfonts',
	'vendor',
	'pdfjs',
	'es'
]);

/** Nickname-shaped: letters/digits in runs joined by single hyphens, 2 to
 * 40 characters. Case-insensitive here (the gate page redirects an
 * uppercase spelling to lowercase); the Backend only ever stores lowercase.
 * Never matches a dot, so a static file like `/robots.txt` can't be taken
 * for one. */
const NICKNAME_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
/** A piece slug or tab segment: same alphabet, up to the Backend's 60-char
 * slug cap (a few more for a `-12` collision suffix). */
const SEGMENT_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

export function isNicknameShaped(value: string): boolean {
	return value.length >= 2 && value.length <= 40 && NICKNAME_SHAPE.test(value);
}

export interface CleanPath {
	/** As typed in the URL (may be mixed case). */
	nickname: string;
	/** The second segment: a tab (`carpool`) or piece slug, or `null` for
	 * the bare group URL. */
	segment: string | null;
}

/** Parses an already de-localized pathname (`/sfcc`, `/sfcc/`,
 * `/sfcc/der-abend`) into its clean URL parts, or `null` for anything
 * that isn't one: an app route, a static file, three or more segments, or
 * a segment of the wrong shape. */
export function parseCleanPath(pathname: string): CleanPath | null {
	const parts = pathname.replace(/^\/+|\/+$/g, '').split('/');
	if (parts.length < 1 || parts.length > 2) return null;
	const [first, second] = parts;
	if (!first || APP_TOP_LEVEL_SEGMENTS.has(first.toLowerCase()) || !isNicknameShaped(first)) return null;
	if (second === undefined) return { nickname: first, segment: null };
	if (second.length > 72 || !SEGMENT_SHAPE.test(second)) return null;
	return { nickname: first, segment: second };
}

/** The one mapping between a readable tab segment (`/sfcc/weekly-notes`)
 * and the two tab-key vocabularies: the member group page's
 * (`groupTabs.ts`, where homework is `primary`) and the guest join page's
 * (`joinTabs.ts`, which has no Members or Teams tab). Must list exactly
 * the Backend's `GROUP_TAB_SEGMENTS`, which reserves these as piece slugs. */
export const GROUP_TAB_SEGMENTS: readonly {
	segment: string;
	member: BuiltinTabKey;
	guest: GuestBuiltinTabKey | null;
}[] = [
	{ segment: 'homework', member: 'primary', guest: 'homework' },
	{ segment: 'tracks', member: 'tracks', guest: 'tracks' },
	{ segment: 'weekly-notes', member: 'weeklyNotes', guest: 'weeklyNotes' },
	{ segment: 'members', member: 'members', guest: null },
	{ segment: 'responsibilities', member: 'responsibilities', guest: 'responsibilities' },
	{ segment: 'carpool', member: 'carpool', guest: 'carpool' },
	{ segment: 'teams', member: 'teams', guest: null },
	{ segment: 'about', member: 'about', guest: 'about' }
];

export function isTabSegment(segment: string | null): boolean {
	return segment !== null && GROUP_TAB_SEGMENTS.some((t) => t.segment === segment.toLowerCase());
}

export function memberTabForSegment(segment: string | null): BuiltinTabKey | null {
	if (segment === null) return null;
	return GROUP_TAB_SEGMENTS.find((t) => t.segment === segment.toLowerCase())?.member ?? null;
}

export function guestTabForSegment(segment: string | null): GuestBuiltinTabKey | null {
	if (segment === null) return null;
	return GROUP_TAB_SEGMENTS.find((t) => t.segment === segment.toLowerCase())?.guest ?? null;
}

export function segmentForMemberTab(tab: BuiltinTabKey): string {
	return GROUP_TAB_SEGMENTS.find((t) => t.member === tab)?.segment ?? 'tracks';
}

/** The member tab a de-localized pathname deep-links to (`/sfcc/carpool`
 * -> `carpool`), or `null`. The group page reads this when it was reached
 * through a clean URL (`reroute` keeps the address bar on `/sfcc/carpool`
 * while rendering `/groups/[id]`); `?tab=` still wins over it. */
export function memberTabFromPath(pathname: string): BuiltinTabKey | null {
	return memberTabForSegment(parseCleanPath(pathname)?.segment ?? null);
}

export function guestTabFromPath(pathname: string): GuestBuiltinTabKey | null {
	return guestTabForSegment(parseCleanPath(pathname)?.segment ?? null);
}

/** What the `[nickname=nickname]` gate pages render from (built by
 * `$lib/server/nicknameGate.ts`). Name and password flag only: the gate
 * never has the group's id or join code. */
export interface NicknameGateData {
	nickname: string;
	segment: string | null;
	groupName: string;
	passwordRequired: boolean;
	loggedIn: boolean;
}

type GroupLinkTarget = { id: string; nickname?: string | null };

/** A group's own page: `/sfcc` when it has a nickname, else the old
 * `/groups/{id}` (which keeps working forever). Unlocalized: wrap in `lh`. */
export function groupHref(group: GroupLinkTarget): string {
	return group.nickname ? `/${group.nickname}` : `/groups/${group.id}`;
}

/** A group page tab: `/sfcc/carpool`, or `/groups/{id}?tab=carpool`. */
export function groupTabHref(group: GroupLinkTarget, tab: BuiltinTabKey): string {
	return group.nickname ? `/${group.nickname}/${segmentForMemberTab(tab)}` : `/groups/${group.id}?tab=${tab}`;
}

/** A piece: `/sfcc/der-abend` when its group has a nickname and the piece
 * a slug, else `/piece/{id}`. `query` (`?defaultTempo=...`) is appended
 * either way. */
export function pieceHref(
	piece: { piece_id: string; slug?: string | null },
	group: { nickname?: string | null } | null | undefined,
	query = ''
): string {
	const base = group?.nickname && piece.slug ? `/${group.nickname}/${piece.slug}` : `/piece/${piece.piece_id}`;
	return `${base}${query}`;
}

/** The address-bar URL for a member switching to `tab` on a nicknamed
 * group's page: `/sfcc/<segment>` with any other query params (`view`,
 * `event`) kept and a stale `?tab=` dropped. `null` when the group has no
 * nickname (the page then leaves the URL alone). Unlocalized. */
export function cleanTabUrl(current: URL, nickname: string | null | undefined, tab: BuiltinTabKey): string | null {
	if (!nickname) return null;
	const params = new URLSearchParams(current.search);
	params.delete('tab');
	const query = params.toString();
	return `/${nickname}/${segmentForMemberTab(tab)}${query ? `?${query}` : ''}`;
}

/** A `reroute` target must be one of the app's own route shapes, never an
 * arbitrary string from a response body. */
export function isRerouteTarget(target: unknown): target is string {
	return typeof target === 'string' && /^\/(?:groups|piece|join)\/[A-Za-z0-9-]+$/.test(target);
}
