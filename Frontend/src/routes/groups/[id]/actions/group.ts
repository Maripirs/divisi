import { fail, redirect } from '@sveltejs/kit';
import { BackendApiError, backendFetch, backendJson } from '$lib/server/backend';
import { m } from '$lib/paraglide/messages';
import { lh } from '$lib/i18n';
import type { GroupPage, PageAudience, SeasonResetOut } from '$lib/server/backendTypes';
import type { Actions } from '../$types';
import { runAction } from './_shared';

/** Partial on both levels: pages left out, and fields left out of a page,
 * keep their stored value. */
function putPageSettings(
	token: string | null,
	groupId: string,
	pages: { page: GroupPage; enabled?: boolean; audience?: PageAudience }[],
	fetch: typeof globalThis.fetch,
	customPages: { id: string; audience: PageAudience }[] = []
) {
	return backendFetch(
		token,
		`/groups/${groupId}/page-settings`,
		{ method: 'PUT', body: JSON.stringify({ pages, custom_pages: customPages }) },
		fetch
	);
}

export const groupActions = {
	updateGuestSettings: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const newPassword = String(form.get('guestPassword') ?? '').trim();
		const removePassword = form.get('removePassword') === 'on';

		// Partial patch (see Backend's `GroupGuestSettingsUpdate`) — only
		// include `guest_password` when the admin actually typed a new one
		// or explicitly asked to remove it. The API never lets them read the
		// current password back, so a blank field must mean "leave it
		// alone", not "clear it". Per-page visibility (formerly
		// `guest_homework_visible`) is B12's separate `updatePageSettings`
		// action below, not this one.
		const body: { guest_password?: string | null } = {};
		if (newPassword) body.guest_password = newPassword;
		else if (removePassword) body.guest_password = null;

		return runAction('guestSettings', () =>
			backendFetch(locals.token, `/groups/${params.id}/guest-settings`, { method: 'PUT', body: JSON.stringify(body) }, fetch)
		);
	},

	// Admin-only clean URL nickname (`/sfcc`). The Backend owns every rule
	// (format, reserved names, uniqueness) and its `detail` is shown as-is.
	// Success redirects to the group's (new) address on this same About tab
	// instead of returning `success`: the page may be open *at* the old
	// clean URL (`/old-name/about`), which stops resolving the moment the
	// nickname changes, so the post-action reload has to happen somewhere
	// that still exists. Always back in admin view: only an admin's save can
	// succeed, the form only renders there, and `action="?/updateNickname"`
	// drops the page's own `?view=admin` from the posted URL. A blank field
	// clears the nickname.
	updateNickname: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const raw = String(form.get('nickname') ?? '').trim();
		let nickname: string | null = null;
		try {
			const group = await backendJson<{ nickname: string | null }>(
				locals.token,
				`/groups/${params.id}/nickname`,
				{ method: 'PUT', body: JSON.stringify({ nickname: raw || null }) },
				fetch
			);
			nickname = group.nickname;
		} catch (err) {
			if (err instanceof BackendApiError) return fail(err.status, { error: err.message, form: 'nickname', nickname: raw });
			throw err;
		}
		throw redirect(303, lh(nickname ? `/${nickname}/about?view=admin` : `/groups/${params.id}?tab=about&view=admin`));
	},

	// Admin-only save of who can open each page. The form has one
	// `audience_*` select per page that is on, and only the audience is sent,
	// so this can't turn a page on or off. About is the exception: it can't
	// be removed, so saving also repairs a group whose About was turned off
	// back when that was possible. Custom pages are `custom_audience_*`.
	updatePageSettings: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const audiences = (prefix: string) =>
			[...form.entries()]
				.filter(([key]) => key.startsWith(prefix))
				.map(([key, value]) => {
					const audience: PageAudience = value === 'everyone' ? 'everyone' : 'members';
					return { name: key.slice(prefix.length), audience };
				});
		const pages = audiences('audience_').map(({ name, audience }) => {
			const page = name as GroupPage;
			return page === 'about' ? { page, audience, enabled: true } : { page, audience };
		});
		const customPages = audiences('custom_audience_').map(({ name, audience }) => ({ id: name, audience }));

		return runAction('pageSettings', () => putPageSettings(locals.token, params.id, pages, fetch, customPages));
	},

	// Admin-only: turn one page on or off. Its audience and its content stay
	// as they were either way.
	addPage: async ({ request, locals, fetch, params }) => {
		const page = String((await request.formData()).get('page') ?? '') as GroupPage;
		return runAction('addPage', () => putPageSettings(locals.token, params.id, [{ page, enabled: true }], fetch));
	},
	removePage: async ({ request, locals, fetch, params }) => {
		const page = String((await request.formData()).get('page') ?? '') as GroupPage;
		return runAction('removePage', () => putPageSettings(locals.token, params.id, [{ page, enabled: false }], fetch));
	},

	// Admin-only, full replace — a regular weekly rehearsal slot (e.g.
	// "Wednesdays at 7pm") the Responsibilities tab's "Next rehearsal"
	// button anchors new dates to. `weekday` empty means "clear it"; the
	// select's own options are '0'-'6' strings (Monday-Sunday, matching the
	// Backend's `date.weekday()` convention) so this just needs `Number(...)`.
	updateRehearsalSchedule: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const weekdayRaw = String(form.get('weekday') ?? '').trim();
		const time = String(form.get('time') ?? '').trim();
		const rehearsalWeekday = weekdayRaw === '' ? null : Number(weekdayRaw);
		const rehearsalTime = weekdayRaw === '' ? null : time;
		if (rehearsalWeekday !== null && (!Number.isInteger(rehearsalWeekday) || !rehearsalTime)) {
			return fail(400, { error: m.rehearsal_choose_day_time(), form: 'rehearsalSchedule' });
		}

		return runAction('rehearsalSchedule', () =>
			backendFetch(
				locals.token,
				`/groups/${params.id}/rehearsal-schedule`,
				{ method: 'PUT', body: JSON.stringify({ rehearsal_weekday: rehearsalWeekday, rehearsal_time: rehearsalTime }) },
				fetch
			)
		);
	},

	// Admin-only, full replace — the free-text blurb on the Info/About tab.
	updateDescription: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const description = String(form.get('description') ?? '').trim();

		return runAction('description', () =>
			backendFetch(locals.token, `/groups/${params.id}/description`, { method: 'PUT', body: JSON.stringify({ description: description || null }) }, fetch)
		);
	},

	// Admin-only "Start new season": permanently deletes each checked
	// category in one Backend transaction (see `app/services/season.py`)
	// and optionally archives every current piece. Not `runAction`: the
	// success payload carries the Backend's per-category counts so the
	// About tab can show what was actually removed. The Backend re-checks
	// `confirm_group_name` itself; the typed-name gate on the page is
	// friction, not the safety check.
	seasonReset: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const body = {
			confirm_group_name: String(form.get('confirmGroupName') ?? ''),
			homework: form.get('homework') === 'on',
			carpool: form.get('carpool') === 'on',
			weekly_notes: form.get('weekly_notes') === 'on',
			responsibilities: form.get('responsibilities') === 'on',
			team_signups: form.get('team_signups') === 'on',
			archive_pieces: form.get('archive_pieces') === 'on'
		};
		try {
			const counts = await backendJson<SeasonResetOut>(
				locals.token,
				`/groups/${params.id}/season-reset`,
				{ method: 'POST', body: JSON.stringify(body) },
				fetch
			);
			return { success: true, form: 'seasonReset', counts };
		} catch (err) {
			if (err instanceof BackendApiError) return fail(err.status, { error: err.message, form: 'seasonReset' });
			throw err;
		}
	},

	// Any member (including an admin, as long as they're not the last one
	// — the Backend's own 409 covers that) can leave a group they belong
	// to. Redirects to `/home` on success since staying on this page no
	// longer makes sense once the caller isn't a member.
	leaveGroup: ({ locals, fetch, params }) =>
		runAction('leaveGroup', async () => {
			const me = await backendJson<{ id: string }>(locals.token, '/auth/me', undefined, fetch);
			await backendFetch(locals.token, `/groups/${params.id}/members/${me.id}`, { method: 'DELETE' }, fetch);
			// Not a `BackendApiError`, so runAction re-throws it — staying on
			// this page makes no sense once the caller isn't a member.
			throw redirect(303, lh('/home'));
		})
} satisfies Actions;
