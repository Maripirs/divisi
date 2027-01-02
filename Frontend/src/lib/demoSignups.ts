import type { GuestResponsibilityDate } from '$lib/api/guest';

/** The name a visitor signed up with in the public demo, by
 * `dateId:roleId`. Kept by the page, never sent. */
export type DemoSignups = Record<string, string>;

/** `dates` with the visitor's own demo sign-ups in them, as if they were
 * real. Each one's id is its `dateId:roleId`. */
export function withDemoSignups(dates: GuestResponsibilityDate[], signups: DemoSignups): GuestResponsibilityDate[] {
	if (Object.keys(signups).length === 0) return dates;
	return dates.map((date) => ({
		...date,
		schedules: date.schedules.map((schedule) => ({
			...schedule,
			roles: schedule.roles.map((role) => {
				const id = `${date.id}:${role.roleId}`;
				if (!(id in signups)) return role;
				const activeCount = role.activeCount + 1;
				return {
					...role,
					activeCount,
					status:
						activeCount < role.neededCount ? 'underfilled' : activeCount > role.neededCount ? 'overfilled' : 'covered',
					signups: [...role.signups, { id, name: signups[id] }]
				};
			})
		}))
	}));
}
