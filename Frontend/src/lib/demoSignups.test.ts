import { describe, expect, it } from 'vitest';
import type { GuestResponsibilityDate } from '$lib/api/guest';
import { withDemoSignups } from './demoSignups';

const role = (roleId: string, neededCount: number) => ({
	roleId,
	roleName: roleId,
	neededCount,
	activeCount: 0,
	status: 'underfilled',
	signups: []
});
const dates: GuestResponsibilityDate[] = ['d1', 'd2'].map((id) => ({
	id,
	date: '2027-01-07T03:00:00Z',
	notes: '',
	locked: false,
	canceled: false,
	schedules: [{ scheduleName: 'Setup', roles: [role('chairs', 2), role('desk', 1)] }]
}));

describe('withDemoSignups', () => {
	it('adds the visitor to just the roles they picked', () => {
		const [first, second] = withDemoSignups(dates, { 'd1:chairs': 'Ana', 'd1:desk': 'Ana' });
		expect(first.schedules[0].roles).toMatchObject([
			{ activeCount: 1, status: 'underfilled', signups: [{ id: 'd1:chairs', name: 'Ana' }] },
			{ activeCount: 1, status: 'covered', signups: [{ id: 'd1:desk', name: 'Ana' }] }
		]);
		expect(second).toEqual(dates[1]);
		expect(dates[0].schedules[0].roles[0].signups).toEqual([]);
	});

	it('changes nothing without sign-ups', () => {
		expect(withDemoSignups(dates, {})).toBe(dates);
	});
});
