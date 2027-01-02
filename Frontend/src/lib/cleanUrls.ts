import { customTabSlug } from './pageTabs';
import type { BuiltinTabKey, GroupTabKey } from '../routes/groups/[id]/groupTabs';
import type { GuestBuiltinTabKey } from '../routes/join/[code]/joinTabs';

/** Clean URLs: a group's optional nickname (`/sfcc`), its tab deep links
 * (`/sfcc/carpool`), and the short names of its pieces and custom pages
 * (`/sfcc/der-abend`), which share one namespace.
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
	'admin',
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

export function segmentForMemberTab(tab: GroupTabKey): string {
	return customTabSlug(tab) ?? GROUP_TAB_SEGMENTS.find((t) => t.member === tab)?.segment ?? 'tracks';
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

/** The second segment itself (`/sfcc/picnic` -> `picnic`), for a page whose
 * tab list decides whether it names a custom page. */
export function segmentFromPath(pathname: string): string | null {
	return parseCleanPath(pathname)?.segment ?? null;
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

/** `base` plus `query` (`?view=admin`, or `''`), joined with `&` when
 * `base` already has a query string of its own. */
function withQuery(base: string, query: string): string {
	if (!query) return base;
	return base.includes('?') ? `${base}&${query.replace(/^\?/, '')}` : `${base}${query}`;
}

/** A group's own page: `/sfcc` when it has a nickname, else the old
 * `/groups/{id}` (which keeps working forever). `query` (`?view=admin`)
 * is appended either way. Unlocalized: wrap in `lh`. */
export function groupHref(group: GroupLinkTarget, query = ''): string {
	return withQuery(group.nickname ? `/${group.nickname}` : `/groups/${group.id}`, query);
}

/** A group page tab: `/sfcc/carpool`, or `/groups/{id}?tab=carpool`, with
 * `query` (`?view=admin`) merged in either way. */
export function groupTabHref(group: GroupLinkTarget, tab: GroupTabKey, query = ''): string {
	const base = group.nickname ? `/${group.nickname}/${segmentForMemberTab(tab)}` : `/groups/${group.id}?tab=${customTabSlug(tab) ?? tab}`;
	return withQuery(base, query);
}

/** A piece, for a member or admin: `/sfcc/der-abend` when its group has a
 * nickname and the piece a slug, else `/piece/{id}`. `query`
 * (`?defaultTempo=...`) is appended either way. Pass a slug only where the
 * viewer can actually open the piece at it: an archived piece's clean URL
 * only resolves for admins, which the callers get for free by taking slugs
 * from the viewer's own `/library/pieces` (members never receive archived
 * entries there). */
export function pieceHref(
	piece: { piece_id: string; slug?: string | null },
	group: { nickname?: string | null } | null | undefined,
	query = ''
): string {
	const base = group?.nickname && piece.slug ? `/${group.nickname}/${piece.slug}` : `/piece/${piece.piece_id}`;
	return withQuery(base, query);
}

/** The nickname a guest view may build clean links under, or `null` to
 * keep the join-code links. Only a logged-out guest already viewing the
 * group at its clean URL (`/sfcc`, `/sfcc/tracks`) qualifies: `reroute`
 * only renders the guest view there after the Backend's `guest-resume`
 * accepted this browser's guest cookie, which also means the group has a
 * guest password. A guest on `/join/{code}` might be in a group with no
 * guest password, whose clean URL only says "ask your director", so they
 * keep `/piece/{id}?code=...`. A signed-in non-member is left out too:
 * `reroute` never renders a piece in place for them (see
 * `resolveCleanPath`), so a clean piece link would only bounce through
 * the gate to the `?code=` URL anyway. `pathname` is de-localized. */
export function guestCleanNickname(pathname: string, loggedIn: boolean): string | null {
	if (loggedIn) return null;
	return parseCleanPath(pathname)?.nickname.toLowerCase() ?? null;
}

/** A piece link in the guest view: `/sfcc/der-abend` when `nickname`
 * (from `guestCleanNickname`) and the piece's slug are both there, else
 * the join-code player link `/piece/{id}?code=...`. `query`
 * (`?defaultTempo=...`) is merged in either way. */
export function guestPieceHref(
	piece: { piece_id: string; slug?: string | null },
	joinCode: string,
	nickname: string | null,
	query = ''
): string {
	if (nickname && piece.slug) return withQuery(`/${nickname}/${piece.slug}`, query);
	return withQuery(`/piece/${piece.piece_id}?code=${encodeURIComponent(joinCode)}`, query);
}

/** The address-bar URL for a member switching to `tab` on a nicknamed
 * group's page: `/sfcc/<segment>` with any other query params (`view`,
 * `event`) kept and a stale `?tab=` dropped. `null` when the group has no
 * nickname (the page then leaves the URL alone). Unlocalized. */
export function cleanTabUrl(current: URL, nickname: string | null | undefined, tab: GroupTabKey): string | null {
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
