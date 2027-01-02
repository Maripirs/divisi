import { m } from '$lib/paraglide/messages';
import { customTabKey, findRequestedTab, type CustomTabKey } from '$lib/pageTabs';
import type { CustomPageOut, GroupOut, GroupPage, GroupPageSettingOut } from '$lib/server/backendTypes';
import type { SessionUser } from '../../+layout.server';

/** The eight built-in tabs. `+page.svelte` switches between these with local
 * `$state` (zero navigation). */
export type BuiltinTabKey = 'primary' | 'tracks' | 'weeklyNotes' | 'members' | 'responsibilities' | 'carpool' | 'teams' | 'about';

/** Any tab of the group page: a built-in one or a custom page (M9). */
export type GroupTabKey = BuiltinTabKey | CustomTabKey;

export interface BuiltinTabEntry {
	key: BuiltinTabKey;
	/** The Backend page this tab shows, as `page-settings` names it. */
	page: GroupPage;
	label: string;
}

export interface CustomTabEntry {
	key: CustomTabKey;
	customPage: CustomPageOut;
	label: string;
}

export type GroupTabEntry = BuiltinTabEntry | CustomTabEntry;

/** One built-in page in the admin's "Add page" menu. */
export interface AddablePage extends BuiltinTabEntry {
	description: string;
}

/** What `+page.server.ts` (with its `+layout.server.ts` parent) has on hand
 * to compute these lists. */
export interface GroupTabData {
	homeworkEnabled: boolean;
	tracksEnabled: boolean;
	weeklyNotesEnabled: boolean;
	membersEnabled: boolean;
	responsibilitiesEnabled: boolean;
	carpoolEnabled: boolean;
	teamsEnabled: boolean;
	/** B12's real, admin-set per-page `enabled` value (`GET
	 * .../page-settings`, admin-only). Empty for a non-admin caller, whose
	 * own `*Enabled` flags above are already accurate for them. For an
	 * admin, this is the only accurate source: their own `*Enabled` flags
	 * always read `true` because the Backend lets an admin's request through
	 * regardless of a page's real setting. */
	pageSettings: GroupPageSettingOut[];
	/** In display order. Always on, for members too. */
	customPages: CustomPageOut[];
}

/** Every page that can be added or removed, in strip order. About isn't
 * here: it is always on, since the group's settings live there. */
const OPTIONAL_PAGES: {
	key: BuiltinTabKey;
	page: GroupPage;
	label: () => string;
	description: () => string;
	/** The caller's own flag, for when `pageSettings` has no row. */
	flag: (data: GroupTabData) => boolean;
}[] = [
	{
		key: 'primary',
		page: 'homework',
		label: m.homework_tab_title,
		description: m.groups_add_page_homework_desc,
		flag: (d) => d.homeworkEnabled
	},
	{
		key: 'tracks',
		page: 'tracks',
		label: m.tracks_tab_title,
		description: m.groups_add_page_tracks_desc,
		flag: (d) => d.tracksEnabled
	},
	{
		key: 'weeklyNotes',
		page: 'weekly_notes',
		label: m.weekly_notes_tab_title,
		description: m.groups_add_page_weekly_notes_desc,
		flag: (d) => d.weeklyNotesEnabled
	},
	{
		key: 'members',
		page: 'members',
		label: m.groups_members_tab_title,
		description: m.groups_add_page_members_desc,
		flag: (d) => d.membersEnabled
	},
	{
		key: 'responsibilities',
		page: 'responsibilities',
		label: m.responsibilities_tab_title,
		description: m.groups_add_page_responsibilities_desc,
		flag: (d) => d.responsibilitiesEnabled
	},
	{
		key: 'carpool',
		page: 'carpool',
		label: m.carpool_tab_title,
		description: m.groups_add_page_carpool_desc,
		flag: (d) => d.carpoolEnabled
	},
	{
		key: 'teams',
		page: 'teams',
		label: m.teams_tab_title,
		description: m.groups_add_page_teams_desc,
		flag: (d) => d.teamsEnabled
	}
];

function isOn(data: GroupTabData, { page, flag }: (typeof OPTIONAL_PAGES)[number]): boolean {
	return data.pageSettings.find((s) => s.page === page)?.enabled ?? flag(data);
}

/** `data.group`/`data.user` are typed `GroupOut | undefined` /
 * `SessionUser | null` in every `PageData` under this route tree, purely to
 * accommodate the shared `+layout.server.ts`'s guest-gate branch (a
 * logged-out visitor on a password-gated group's member link: see that
 * file's own comment on why its two branches have to line up field for
 * field). Every actual consumer of `data.group`/`data.user`, every Tab
 * component, and the leaf `+page.svelte` itself, only ever renders once the
 * caller has already checked `data.gate` and taken the non-gate branch,
 * where both are always genuinely present. This is the one place that
 * invariant gets asserted, so call sites can go back to treating them as
 * the plain, always-defined values they actually are at runtime.
 *
 * Throws (rather than silently falling back to something wrong) if the
 * invariant is somehow violated: that would mean a real bug in the
 * `data.gate` branching upstream, not a normal path through this code. */
export function assertUngated<T extends { group?: GroupOut; user?: SessionUser | null }>(
	data: T
): asserts data is T & { group: GroupOut; user: SessionUser } {
	if (!data.group || !data.user) {
		throw new Error('Group page data missing outside the guest gate, should be unreachable.');
	}
}

/** The group page's tab list: every built-in page that is on, in order, then
 * the group's own pages, then About.
 * The same for a member and for an admin in either view. */
export function computeGroupTabs(data: GroupTabData): GroupTabEntry[] {
	return [
		...OPTIONAL_PAGES.filter((p) => isOn(data, p)).map(({ key, page, label }) => ({ key, page, label: label() })),
		...data.customPages.map((p) => ({ key: customTabKey(p.slug), customPage: p, label: p.title })),
		{ key: 'about', page: 'about', label: m.groups_about_tab_title() }
	];
}

/** The pages that are off, for the admin's "Add page" menu. */
export function computeAddablePages(data: GroupTabData): AddablePage[] {
	return OPTIONAL_PAGES.filter((p) => !isOn(data, p)).map(({ key, page, label, description }) => ({
		key,
		page,
		label: label(),
		description: description()
	}));
}

/** The tab the group page opens on. A requested tab (`?tab=`, or the clean
 * URL's `/sfcc/<segment>`) wins only when it's actually in `visible` for
 * this viewer; anything else (hidden by page settings, disabled, a typo)
 * quietly falls back to the default landing tab instead of erroring:
 * Homework while there's active homework to do, otherwise Rehearsal
 * Tracks (also when Homework itself is hidden), or the first visible tab
 * when Tracks is hidden too. */
export function pickInitialTab(
	requested: string | null,
	visible: readonly GroupTabKey[],
	hasActiveHomework: boolean
): GroupTabKey {
	const match = findRequestedTab(requested, visible);
	if (match) return match;
	if (hasActiveHomework && visible.includes('primary')) return 'primary';
	return visible.includes('tracks') ? 'tracks' : (visible[0] ?? 'about');
}
