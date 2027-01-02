import { describe, expect, it } from 'vitest';
import { memberTabFromPath } from '$lib/cleanUrls';
import type { CustomPageOut, GroupPage } from '$lib/server/backendTypes';
import { computeAddablePages, computeGroupTabs, pickInitialTab, type GroupTabData } from './groupTabs';

const allEnabled: GroupTabData = {
	homeworkEnabled: true,
	tracksEnabled: true,
	weeklyNotesEnabled: true,
	membersEnabled: true,
	responsibilitiesEnabled: true,
	carpoolEnabled: true,
	teamsEnabled: true,
	pageSettings: [],
	customPages: []
};

const customPage = (title: string, slug: string): CustomPageOut => ({
	id: `id-${slug}`,
	group_id: 'g1',
	title,
	slug,
	audience: 'members',
	min_identity: 'anyone',
	blocks: []
});

const ALL_PAGES: GroupPage[] = [
	'homework',
	'tracks',
	'weekly_notes',
	'members',
	'responsibilities',
	'carpool',
	'teams',
	'about'
];

/** What an admin gets: their own flags always read true (Backend bypass),
 * so only the `pageSettings` rows say what's really on. */
function adminData(on: GroupPage[]): GroupTabData {
	return {
		...allEnabled,
		pageSettings: ALL_PAGES.map((page) => ({
			page,
			enabled: on.includes(page),
			audience: 'members',
			min_identity: 'anyone'
		}))
	};
}

const keys = (tabs: { key: string }[]) => tabs.map((t) => t.key);

describe('computeGroupTabs', () => {
	it('lists every built-in tab, in order, with About last, when every page is on', () => {
		const all = ['primary', 'tracks', 'weeklyNotes', 'members', 'responsibilities', 'carpool', 'teams', 'about'];
		expect(keys(computeGroupTabs(allEnabled))).toEqual(all);
		expect(keys(computeGroupTabs(adminData(ALL_PAGES)))).toEqual(all);
	});

	it.each([
		['homeworkEnabled', 'primary'],
		['tracksEnabled', 'tracks'],
		['weeklyNotesEnabled', 'weeklyNotes'],
		['membersEnabled', 'members'],
		['responsibilitiesEnabled', 'responsibilities'],
		['carpoolEnabled', 'carpool'],
		['teamsEnabled', 'teams']
	] as const)('leaves out only the page a member finds off (%s)', (flag, key) => {
		const tabs = keys(computeGroupTabs({ ...allEnabled, [flag]: false }));
		expect(tabs).toEqual(keys(computeGroupTabs(allEnabled)).filter((k) => k !== key));
	});

	it("goes by pageSettings, not the admin's always-true flags", () => {
		const data = adminData(['homework', 'tracks', 'members', 'carpool', 'about']);
		expect(keys(computeGroupTabs(data))).toEqual(['primary', 'tracks', 'members', 'carpool', 'about']);
	});

	it('gives an admin the same list a member of that group gets', () => {
		const member = { ...allEnabled, tracksEnabled: false, teamsEnabled: false };
		const admin = adminData(['homework', 'weekly_notes', 'members', 'responsibilities', 'carpool', 'about']);
		expect(computeGroupTabs(admin)).toEqual(computeGroupTabs(member));
	});

	it('puts custom pages after the built-in ones and before About, in the order given, for everyone', () => {
		const customPages = [customPage('Tour', 'tour'), customPage('Picnic', 'picnic')];
		const member = computeGroupTabs({ ...allEnabled, teamsEnabled: false, customPages });
		expect(keys(member).slice(-4)).toEqual(['carpool', 'page:tour', 'page:picnic', 'about']);
		expect(member.at(-2)).toEqual({ key: 'page:picnic', customPage: customPages[1], label: 'Picnic' });
		const admin = computeGroupTabs({ ...adminData(['homework']), customPages });
		expect(keys(admin)).toEqual(['primary', 'page:tour', 'page:picnic', 'about']);
	});

	it('always keeps About, even if its setting is off', () => {
		expect(keys(computeGroupTabs(adminData([])))).toEqual(['about']);
	});
});

describe('computeAddablePages', () => {
	it('offers exactly the pages that are off, in strip order, each with a description', () => {
		const addable = computeAddablePages(adminData(['homework', 'tracks', 'members', 'about']));
		expect(addable.map((p) => p.page)).toEqual(['weekly_notes', 'responsibilities', 'carpool', 'teams']);
		expect(addable.every((p) => p.label && p.description)).toBe(true);
	});

	it('is empty when everything is on, and never offers About', () => {
		expect(computeAddablePages(adminData(ALL_PAGES))).toEqual([]);
		expect(computeAddablePages(adminData([])).map((p) => p.page)).not.toContain('about');
	});
});

describe('pickInitialTab', () => {
	const visible = computeGroupTabs(allEnabled).map((t) => t.key);

	it('opens a requested tab the viewer can see', () => {
		expect(pickInitialTab('carpool', visible, true)).toBe('carpool');
		expect(pickInitialTab(memberTabFromPath('/sfcc/weekly-notes'), visible, false)).toBe('weeklyNotes');
	});

	it('opens a custom page by its slug, and never mistakes one for a built-in tab', () => {
		const withPages = [...visible, 'page:picnic', 'page:primary'] as const;
		expect(pickInitialTab('picnic', withPages, true)).toBe('page:picnic');
		expect(pickInitialTab('PICNIC', withPages, true)).toBe('page:picnic');
		expect(pickInitialTab('primary', withPages, false)).toBe('primary');
		expect(pickInitialTab('deleted-page', withPages, false)).toBe('tracks');
	});

	it('falls back to the landing tab for a hidden, unknown, or missing request', () => {
		const hidden = computeGroupTabs({ ...allEnabled, membersEnabled: false, carpoolEnabled: false }).map(
			(t) => t.key
		);
		expect(pickInitialTab('members', hidden, true)).toBe('primary');
		expect(pickInitialTab('carpool', hidden, false)).toBe('tracks');
		expect(pickInitialTab('nonsense', visible, true)).toBe('primary');
		expect(pickInitialTab(null, visible, false)).toBe('tracks');
	});

	it('lands on tracks when homework itself is hidden, even with active homework', () => {
		const noHomework = computeGroupTabs({ ...allEnabled, homeworkEnabled: false }).map((t) => t.key);
		expect(pickInitialTab(null, noHomework, true)).toBe('tracks');
		expect(pickInitialTab(memberTabFromPath('/sfcc/homework'), noHomework, true)).toBe('tracks');
	});

	it("sends an admin's link to an off page to the landing tab too", () => {
		const on = computeGroupTabs(adminData(['homework', 'tracks', 'about'])).map((t) => t.key);
		expect(pickInitialTab('teams', on, true)).toBe('primary');
		expect(pickInitialTab('teams', on, false)).toBe('tracks');
	});

	it('falls back to the first visible tab when Tracks is hidden too', () => {
		expect(pickInitialTab('weeklyNotes', ['members', 'carpool', 'about'], true)).toBe('members');
		expect(pickInitialTab(null, ['about'], false)).toBe('about');
	});
});
