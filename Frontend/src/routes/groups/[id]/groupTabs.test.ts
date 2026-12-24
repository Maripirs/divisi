import { describe, expect, it } from 'vitest';
import { memberTabFromPath } from '$lib/cleanUrls';
import type { GroupPage } from '$lib/server/backendTypes';
import { computeGroupTabs, pickInitialTab, type GroupTabData } from './groupTabs';

const allEnabled: GroupTabData = {
	homeworkEnabled: true,
	weeklyNotesEnabled: true,
	membersEnabled: true,
	responsibilitiesEnabled: true,
	carpoolEnabled: true,
	teamsEnabled: true,
	pageSettings: []
};

describe('computeGroupTabs', () => {
	it('lists every built-in tab, in order, with About last, when every page is enabled', () => {
		const tabs = computeGroupTabs(allEnabled, 'member');
		expect(tabs.map((t) => t.key)).toEqual([
			'primary',
			'tracks',
			'weeklyNotes',
			'members',
			'responsibilities',
			'carpool',
			'teams',
			'about'
		]);
	});

	it('labels each tab the same in member and admin mode', () => {
		const member = computeGroupTabs(allEnabled, 'member');
		const admin = computeGroupTabs(allEnabled, 'admin');
		expect(admin).toEqual(member);
	});

	it('hides a built-in tab a member has no access to, but tracks/about stay unconditional', () => {
		const tabs = computeGroupTabs({ ...allEnabled, homeworkEnabled: false, membersEnabled: false }, 'member');
		expect(tabs.map((t) => t.key)).toEqual(['tracks', 'weeklyNotes', 'responsibilities', 'carpool', 'teams', 'about']);
	});

	it('hides carpool from a member when it is disabled, but tracks/about stay unconditional', () => {
		const tabs = computeGroupTabs({ ...allEnabled, carpoolEnabled: false }, 'member');
		expect(tabs.map((t) => t.key)).toEqual([
			'primary',
			'tracks',
			'weeklyNotes',
			'members',
			'responsibilities',
			'teams',
			'about'
		]);
	});

	it('hides teams from a member when it is disabled, but tracks/about stay unconditional', () => {
		const tabs = computeGroupTabs({ ...allEnabled, teamsEnabled: false }, 'member');
		expect(tabs.map((t) => t.key)).toEqual([
			'primary',
			'tracks',
			'weeklyNotes',
			'members',
			'responsibilities',
			'carpool',
			'about'
		]);
	});

	it('admin mode shows every built-in tab regardless of the member flags', () => {
		const tabs = computeGroupTabs(
			{
				homeworkEnabled: false,
				weeklyNotesEnabled: false,
				membersEnabled: false,
				responsibilitiesEnabled: false,
				carpoolEnabled: false,
				teamsEnabled: false,
				pageSettings: []
			},
			'admin'
		);
		expect(tabs.map((t) => t.key)).toEqual([
			'primary',
			'tracks',
			'weeklyNotes',
			'members',
			'responsibilities',
			'carpool',
			'teams',
			'about'
		]);
	});

	it("member-mode preview reflects pageSettings' real enabled value, not the admin-bypassed *Enabled flags", () => {
		// B12 fix: an admin's own `homeworkEnabled` etc. are always `true`
		// (the Backend lets an admin's request through regardless), so the
		// "view as member" preview must consult the real `page-settings` row
		// instead when one is present.
		const tabs = computeGroupTabs(
			{
				...allEnabled,
				pageSettings: [{ page: 'homework', enabled: false, audience: 'members', min_identity: 'anyone' }]
			},
			'member'
		);
		expect(tabs.map((t) => t.key)).toEqual([
			'tracks',
			'weeklyNotes',
			'members',
			'responsibilities',
			'carpool',
			'teams',
			'about'
		]);
	});

	it("member-mode preview reflects carpool's real pageSettings enabled value too", () => {
		const tabs = computeGroupTabs(
			{
				...allEnabled,
				pageSettings: [{ page: 'carpool', enabled: false, audience: 'members', min_identity: 'anyone' }]
			},
			'member'
		);
		expect(tabs.map((t) => t.key)).toEqual([
			'primary',
			'tracks',
			'weeklyNotes',
			'members',
			'responsibilities',
			'teams',
			'about'
		]);
	});

	it("member-mode preview reflects teams' real pageSettings enabled value too", () => {
		const tabs = computeGroupTabs(
			{
				...allEnabled,
				pageSettings: [{ page: 'teams', enabled: false, audience: 'members', min_identity: 'anyone' }]
			},
			'member'
		);
		expect(tabs.map((t) => t.key)).toEqual([
			'primary',
			'tracks',
			'weeklyNotes',
			'members',
			'responsibilities',
			'carpool',
			'about'
		]);
	});
});

describe('computeGroupTabs with onlyActivePages', () => {
	const setting = (page: GroupPage, enabled: boolean) => ({
		page,
		enabled,
		audience: 'members' as const,
		min_identity: 'anyone' as const
	});
	// An admin's own `*Enabled` flags always read true (Backend bypass), so
	// only the real `pageSettings` rows say what's actually on.
	const fourPages: GroupTabData = {
		...allEnabled,
		pageSettings: [
			setting('homework', true),
			setting('tracks', true),
			setting('weekly_notes', false),
			setting('members', true),
			setting('about', true),
			setting('responsibilities', false),
			setting('carpool', true),
			setting('teams', false)
		]
	};

	it('admin view shows only the enabled pages, plus About', () => {
		const tabs = computeGroupTabs(fourPages, 'admin', true);
		expect(tabs.map((t) => t.key)).toEqual(['primary', 'tracks', 'members', 'carpool', 'about']);
	});

	it('admin view still shows every tab with the option off (the default)', () => {
		expect(computeGroupTabs(fourPages, 'admin').map((t) => t.key)).toEqual(
			computeGroupTabs(allEnabled, 'admin').map((t) => t.key)
		);
		expect(computeGroupTabs(fourPages, 'admin', false)).toHaveLength(8);
	});

	it('hides Tracks too when its page setting is off, but never About', () => {
		const data: GroupTabData = {
			...allEnabled,
			pageSettings: (
				['homework', 'tracks', 'weekly_notes', 'members', 'about', 'responsibilities', 'carpool', 'teams'] as const
			).map((p) => setting(p, false))
		};
		expect(computeGroupTabs(data, 'admin', true).map((t) => t.key)).toEqual(['about']);
	});

	it('does not change member view', () => {
		expect(computeGroupTabs(fourPages, 'member', true)).toEqual(computeGroupTabs(fourPages, 'member'));
	});
});

describe('pickInitialTab', () => {
	const visible = computeGroupTabs(allEnabled, 'member').map((t) => t.key);

	it('opens a requested tab the viewer can see', () => {
		expect(pickInitialTab('carpool', visible, true)).toBe('carpool');
		expect(pickInitialTab(memberTabFromPath('/sfcc/weekly-notes'), visible, false)).toBe('weeklyNotes');
	});

	it('falls back to the landing tab for a hidden, unknown, or missing request', () => {
		const hidden = computeGroupTabs({ ...allEnabled, membersEnabled: false, carpoolEnabled: false }, 'member').map(
			(t) => t.key
		);
		expect(pickInitialTab('members', hidden, true)).toBe('primary');
		expect(pickInitialTab('carpool', hidden, false)).toBe('tracks');
		expect(pickInitialTab('nonsense', visible, true)).toBe('primary');
		expect(pickInitialTab(null, visible, false)).toBe('tracks');
	});

	it('lands on tracks when homework itself is hidden, even with active homework', () => {
		const noHomework = computeGroupTabs({ ...allEnabled, homeworkEnabled: false }, 'member').map((t) => t.key);
		expect(pickInitialTab(null, noHomework, true)).toBe('tracks');
		expect(pickInitialTab(memberTabFromPath('/sfcc/homework'), noHomework, true)).toBe('tracks');
	});

	it('falls back to the first visible tab when Tracks is hidden too', () => {
		expect(pickInitialTab('weeklyNotes', ['members', 'carpool', 'about'], true)).toBe('members');
		expect(pickInitialTab(null, ['about'], false)).toBe('about');
	});
});
