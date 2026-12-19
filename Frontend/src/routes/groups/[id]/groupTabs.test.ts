import { describe, expect, it } from 'vitest';
import { memberTabFromPath } from '$lib/cleanUrls';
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
	it('lists every built-in tab, in order, with Info last, when every page is enabled', () => {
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
});
