import { describe, expect, it } from 'vitest';
import { computeGuestTabs, type GuestTabData } from './joinTabs';

const allVisible: GuestTabData = {
	tracksVisible: true,
	homeworkVisible: true,
	weeklyNotesVisible: true,
	responsibilitiesVisible: true,
	carpoolVisible: true,
	aboutVisible: true,
	customPages: []
};

describe('computeGuestTabs', () => {
	it('leads with Tracks and lists every visible built-in in order', () => {
		const tabs = computeGuestTabs(allVisible);
		expect(tabs.map((t) => t.key)).toEqual([
			'tracks',
			'homework',
			'weeklyNotes',
			'responsibilities',
			'carpool',
			'about'
		]);
	});

	it('hides a built-in tab the group has not opted into guest visibility', () => {
		const tabs = computeGuestTabs({ ...allVisible, homeworkVisible: false, responsibilitiesVisible: false });
		expect(tabs.map((t) => t.key)).toEqual(['tracks', 'weeklyNotes', 'carpool', 'about']);
	});

	it('hides Tracks when it is closed to guests', () => {
		const tabs = computeGuestTabs({ ...allVisible, tracksVisible: false });
		expect(tabs[0].key).toBe('homework');
		expect(tabs.map((t) => t.key)).not.toContain('tracks');
	});

	it('hides carpool when the group has not opted it into guest visibility', () => {
		const tabs = computeGuestTabs({ ...allVisible, carpoolVisible: false });
		expect(tabs.map((t) => t.key)).toEqual(['tracks', 'homework', 'weeklyNotes', 'responsibilities', 'about']);
	});

	it('puts custom pages before About, and alone works too', () => {
		const customPages = [
			{ id: 'p1', group_id: 'g1', title: 'Picnic', slug: 'picnic', audience: 'everyone' as const, min_identity: 'anyone' as const, blocks: [] }
		];
		expect(computeGuestTabs({ ...allVisible, customPages }).slice(-2)).toEqual([
			{ key: 'page:picnic', label: 'Picnic' },
			expect.objectContaining({ key: 'about' })
		]);
		const closed = Object.fromEntries(Object.keys(allVisible).map((key) => [key, false])) as unknown as GuestTabData;
		expect(computeGuestTabs({ ...closed, customPages }).map((t) => t.key)).toEqual(['page:picnic']);
	});

	it('hides about when the group has not opted it into guest visibility', () => {
		const tabs = computeGuestTabs({ ...allVisible, aboutVisible: false });
		expect(tabs.map((t) => t.key)).toEqual(['tracks', 'homework', 'weeklyNotes', 'responsibilities', 'carpool']);
	});
});
