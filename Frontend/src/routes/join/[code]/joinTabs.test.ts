import { describe, expect, it } from 'vitest';
import { computeGuestTabs, type GuestTabData } from './joinTabs';

const allVisible: GuestTabData = {
	tracksVisible: true,
	homeworkVisible: true,
	weeklyNotesVisible: true,
	responsibilitiesVisible: true,
	carpoolVisible: true,
	aboutVisible: true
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

	it('hides about when the group has not opted it into guest visibility', () => {
		const tabs = computeGuestTabs({ ...allVisible, aboutVisible: false });
		expect(tabs.map((t) => t.key)).toEqual(['tracks', 'homework', 'weeklyNotes', 'responsibilities', 'carpool']);
	});
});
