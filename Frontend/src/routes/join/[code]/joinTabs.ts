import { m } from '$lib/paraglide/messages';
import { customTabKey, type CustomTabKey } from '$lib/pageTabs';
import type { CustomPageOut } from '$lib/server/backendTypes';

/** The guest join page's built-in tabs, in their fixed display order.
 * Deliberately a smaller, differently-ordered set than the member side's
 * `../groups/[id]/groupTabs.ts` (`BuiltinTabKey`) — a guest never sees
 * Members or Info/Settings, and Tracks leads instead of Homework.
 *
 * B31/F36: `carpool` joined this list as a built-in tab, promoted from the
 * generic `GroupCustomPage` system (its one and only template), which the
 * Backend dropped entirely. There is no more per-group "which custom pages
 * exist" question to answer.
 *
 * B33/F39: `about` joined too, gated on `aboutVisible` like every other
 * guest tab (unlike the member side's own `about`, which is unconditional —
 * a guest sees it only when the admin opted the page into `everyone`). */
export type GuestBuiltinTabKey =
	| 'tracks'
	| 'homework'
	| 'weeklyNotes'
	| 'responsibilities'
	| 'carpool'
	| 'about';

/** Any guest tab: a built-in one or a custom page (M9) open to guests. */
export type GuestTabKey = GuestBuiltinTabKey | CustomTabKey;

export interface GuestTabEntry {
	label: string;
	key: GuestTabKey;
}

/** What `/join/[code]`'s own resolved `GuestJoinResult` has on hand to
 * compute this list. */
export interface GuestTabData {
	tracksVisible: boolean;
	homeworkVisible: boolean;
	weeklyNotesVisible: boolean;
	responsibilitiesVisible: boolean;
	carpoolVisible: boolean;
	aboutVisible: boolean;
	customPages: CustomPageOut[];
}

/** F31/B31: the guest counterpart to `groupTabs.ts`'s `computeGroupTabs` —
 * same idea (ordered, filtered, labeled tabs), custom pages before About
 * included. */
export function computeGuestTabs(data: GuestTabData): GuestTabEntry[] {
	const tabs: { key: GuestTabKey; visible: boolean; label: string }[] = [
		{ key: 'tracks', visible: data.tracksVisible, label: m.tracks_tab_title() },
		{ key: 'homework', visible: data.homeworkVisible, label: m.homework_tab_title() },
		{ key: 'weeklyNotes', visible: data.weeklyNotesVisible, label: m.weekly_notes_tab_title() },
		{ key: 'responsibilities', visible: data.responsibilitiesVisible, label: m.responsibilities_tab_title() },
		{ key: 'carpool', visible: data.carpoolVisible, label: m.carpool_tab_title() },
		...data.customPages.map((p) => ({ key: customTabKey(p.slug), visible: true, label: p.title })),
		{ key: 'about', visible: data.aboutVisible, label: m.groups_about_tab_title() }
	];

	return tabs.filter((b) => b.visible).map(({ key, label }) => ({ key, label }));
}
