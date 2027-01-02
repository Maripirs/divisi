import { redirect } from '@sveltejs/kit';
import { backendJson, BackendApiError } from '$lib/server/backend';
import { m } from '$lib/paraglide/messages';
import { lh } from '$lib/i18n';
import { isPastDueDate } from '$lib/utils/dates';
import { findAnyGuestJoinCode } from '$lib/server/guestSession';
import { pieceHref } from '$lib/cleanUrls';
import type { GroupOut, GroupPage, GroupPageSettingOut, HomeworkOut, LibraryEntryOut, ResponsibilityDateOut } from '$lib/server/backendTypes';
import type { PageServerLoad } from './$types';

// B12: a group admin can disable the `homework`/`responsibilities` page for
// members, which makes the corresponding `GET /groups/{id}/...` 403 for a
// non-admin member of that group — treated here as "nothing from this
// group" rather than failing the whole Home load over one group's settings.
async function groupJsonOrEmpty<T>(
	token: string | null,
	path: string,
	fetch: typeof globalThis.fetch
): Promise<T[]> {
	try {
		return await backendJson<T[]>(token, path, undefined, fetch);
	} catch (err) {
		if (err instanceof BackendApiError && err.status === 403) return [];
		throw err;
	}
}

/** The pages an admin has removed from one group. The Backend always lets an
 * admin's own requests through, so their Home has to check the real setting.
 * A member needs no check: the Backend already 403s a removed page. */
async function loadRemovedPages(
	token: string,
	group: GroupOut,
	fetch: typeof globalThis.fetch
): Promise<Set<GroupPage>> {
	if (group.role !== 'admin') return new Set();
	const settings = await groupJsonOrEmpty<GroupPageSettingOut>(token, `/groups/${group.id}/page-settings`, fetch);
	return new Set(settings.filter((s) => !s.enabled).map((s) => s.page));
}

/** The redirect gate keys off the session cookie, not `parent()`'s `user`:
 * on a cold Backend start the root layout hands back an optimistic user
 * (see `+layout.server.ts`) and this just needs "is there a session". The
 * actual Home data is returned as an unawaited promise so the shell +
 * loading state paint immediately instead of blocking on a fan-out of
 * per-group Backend calls while the Backend is still waking.
 *
 * A visitor with no real session but an active guest-password cookie for
 * some group (see `findAnyGuestJoinCode`) has no real "Home" (there's no
 * Backend concept of "this guest's groups", just whichever one group they
 * unlocked) — their own closest equivalent, `/join/{code}`, is where this
 * sends them instead of a login wall they have no account to clear. */
export const load: PageServerLoad = async ({ parent, locals, cookies, fetch }) => {
	if (!locals.token) {
		const guestCode = findAnyGuestJoinCode(cookies);
		throw redirect(303, guestCode ? lh(`/join/${guestCode}`) : lh('/login?redirectTo=/home'));
	}
	const { user } = await parent();
	// `user` may be the layout's cold-start stub, but its `id` is real
	// (decoded from the session JWT), which is all the `reason` calc needs.
	return { home: loadHome(locals.token, user?.id ?? '', fetch) };
};

/** Piece id -> slug for the homework play links' clean URLs
 * (`/sfcc/der-abend`), from the caller's own library. Only fetched when
 * some group has a nickname (no clean URL to build otherwise), and a
 * failure just means the old `/piece/{id}` links, never a broken Home.
 * Archived pieces are left out even for an admin, same as Home's own
 * listing: a member's library never has them, and the old link still
 * works for anyone who can open one. */
async function loadPieceSlugs(
	token: string,
	groups: GroupOut[],
	fetch: typeof globalThis.fetch
): Promise<Map<string, string>> {
	if (!groups.some((g) => g.nickname)) return new Map();
	try {
		const library = await backendJson<LibraryEntryOut[]>(token, '/library/pieces', undefined, fetch);
		return new Map(
			library
				.filter((e) => e.owner_type === 'group' && e.slug && !e.archived_at)
				.map((e) => [e.piece_id, e.slug!])
		);
	} catch {
		return new Map();
	}
}

async function loadHome(token: string, userId: string, fetch: typeof globalThis.fetch) {
	const groups = await backendJson<GroupOut[]>(token, '/groups', undefined, fetch);
	const removedPages = await Promise.all(groups.map((g) => loadRemovedPages(token, g, fetch)));
	const [homeworkByGroup, pieceSlugs] = await Promise.all([
		Promise.all(
			groups.map((g, i) =>
				removedPages[i].has('homework')
					? []
					: groupJsonOrEmpty<HomeworkOut>(token, `/groups/${g.id}/homework`, fetch)
			)
		),
		loadPieceSlugs(token, groups, fetch)
	]);
	const responsibilitiesByGroup = await Promise.all(
		groups.map((g, i) =>
			removedPages[i].has('responsibilities')
				? []
				: groupJsonOrEmpty<ResponsibilityDateOut>(token, `/groups/${g.id}/responsibilities/dates`, fetch)
		)
	);
	const groupNameById = new Map(groups.map((g) => [g.id, g.name]));
	const groupById = new Map(groups.map((g) => [g.id, g]));
	const now = new Date();
	// No due date at all reads as "still relevant" (open-ended), same stance
	// the Homework tab's own current/past split takes (`HomeworkTab.svelte`);
	// only a due date that's actually passed makes a homework item past.
	const isActiveHomework = (hw: HomeworkOut) => hw.due_date === null || !isPastDueDate(hw.due_date);

	// Earliest-due-first across every group — the Backend already orders
	// each group's own list that way, this just merges them. Past-due
	// homework never surfaces on Home at all (it still lives in its own
	// group's Homework tab, collapsed under "Past homework"): once it's
	// overdue there's nothing left to act on it for, so it shouldn't keep
	// occupying space on the one screen meant to surface what's next.
	const homework = homeworkByGroup
		.flat()
		.filter(isActiveHomework)
		.sort((a, b) => {
			if (a.due_date === b.due_date) return 0;
			if (a.due_date === null) return 1;
			if (b.due_date === null) return -1;
			return a.due_date.localeCompare(b.due_date);
		})
		.map((hw) => ({
			...hw,
			groupName: groupNameById.get(hw.group_id) ?? m.home_unknown_group(),
			pieceHref: hw.piece_id
				? pieceHref({ piece_id: hw.piece_id, slug: pieceSlugs.get(hw.piece_id) }, groupById.get(hw.group_id))
				: null
		}));

	// Only upcoming, still-active dates that are actually relevant to this
	// member: either they're already signed up for something on it, or it
	// still needs volunteers — a date every role of which is already
	// covered by other people isn't something to surface on Home. A past
	// or canceled date is never relevant either way. Earliest-first, same
	// convention as homework above (the Backend already orders each
	// group's own list that way). `ResponsibilityDateOut` carries no
	// `group_id` of its own (a date can span several role sets), so the
	// group is attached here from which per-group fetch produced it, not
	// looked up afterward.
	const responsibilities = responsibilitiesByGroup
		.flatMap((dates, i) =>
			dates.map((d) => ({ ...d, groupId: groups[i].id, groupNickname: groups[i].nickname ?? null, groupName: groups[i].name }))
		)
		.filter((d) => !d.canceled && new Date(d.date) >= now)
		.map((d) => ({
			...d,
			// Flat role list across every role set on the date — Home only
			// needs "am I in it" / "does anything still need people".
			roleSetNames: d.schedules.map((s) => s.schedule_name).join(', '),
			// Why this date is relevant enough to surface at all — shown on
			// Home so the reason isn't a mystery, and used there to decide
			// whether the row is dismissible (a personal commitment isn't;
			// an open call for volunteers is). Enrolled wins when both are
			// true — "you're already covering this" matters more to the
			// member than "it also still needs others".
			reason: d.schedules
				.flatMap((s) => s.roles)
				.some((r) => r.signups.some((s) => s.user_id === userId))
				? ('enrolled' as const)
				: ('needs_volunteers' as const)
		}))
		.filter(
			(d) =>
				d.reason === 'enrolled' ||
				d.schedules.flatMap((s) => s.roles).some((r) => r.status === 'underfilled')
		)
		.sort((a, b) => a.date.localeCompare(b.date))
		// Capped to the soonest few — an admin planning ahead (dates months
		// out) shouldn't turn this into a second homework list.
		.slice(0, 3);

	return {
		groups,
		homework,
		responsibilities
	};
}
