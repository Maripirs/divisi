import { error, fail, redirect } from '@sveltejs/kit';
import { PUBLIC_API_BASE_URL } from '$env/static/public';
import { m } from '$lib/paraglide/messages';
import { lh } from '$lib/i18n';
import { groupTabHref, isNicknameShaped } from '$lib/cleanUrls';
import { extractMusicXmlText, isMxl } from '$lib/musicxml/mxl';
import { backendFetch, backendJson, BackendApiError } from '$lib/server/backend';
import type { GroupOut, LibraryEntryOut, WorkingDraftOut } from '$lib/server/backendTypes';
import type { PageServerLoad, Actions } from './$types';

/** Overwrites a draft version's music file in place (`PUT
 * /library/versions/{id}/file`, no new version row), the save behind both
 * Confirm parts and the note editor. Always plain MusicXML text: the page
 * only ever holds unpacked MusicXML (see `load` below), so a piece that came
 * in as `.mxl` is stored as `.musicxml` from its first save on. Raw `fetch`
 * (not `backendFetch`) for the multipart body, same reasoning as
 * `groups/[id]/actions/tracks.ts`'s uploads: `backendFetch` force-sets
 * `Content-Type: application/json` whenever a body is present, which breaks
 * a multipart body. Returns the failure, or null on success. */
async function putDraftFile(
	token: string | null,
	fetchFn: typeof fetch,
	draftId: string,
	xml: string,
	fileName: string
): Promise<{ status: number; error: string } | null> {
	const body = new FormData();
	body.set('file', new Blob([xml], { type: 'application/xml' }), fileName);
	let res: Response;
	try {
		res = await fetchFn(`${PUBLIC_API_BASE_URL}/library/versions/${draftId}/file`, {
			method: 'PUT',
			headers: { Authorization: `Bearer ${token}` },
			body
		});
	} catch {
		return { status: 503, error: m.errors_could_not_reach_server() };
	}
	if (!res.ok) {
		const errBody = (await res.json().catch(() => ({}))) as { detail?: string };
		return { status: res.status, error: errBody.detail ?? m.upload_failed({ status: res.status }) };
	}
	return null;
}

/** `score.mxl` -> `score.musicxml`: the name a saved edit goes under, so
 * the stored name keeps saying what the bytes are. */
function musicXmlFileName(original: string | null | undefined): string {
	const base = (original ?? '').replace(/\.[^./]*$/, '').trim();
	return `${base || 'score'}.musicxml`;
}

/** Admin-only "review & AI edit" page, always reachable for a piece that
 * has both a music file and a PDF -- not gated on anything having been
 * generated first (merged from two earlier, separately-reachable pages:
 * a review-only page only reachable while a draft was pending, and an
 * "AI edit" page only reachable when nothing was pending -- the user
 * wanted one page, always available, that does both).
 *
 * Shows whichever of two things is relevant right now:
 * - A pending working-draft `PieceVersion` (left unpublished by either
 *   "Generate lyrics from PDF" or "AI edit" -- both land in the same
 *   one-working-draft-slot per piece, see either Backend route's own doc
 *   comment for why neither auto-publishes): its PDF/score, with
 *   Approve/Discard actions.
 * - Otherwise, the piece's current *live* version: its PDF/score, with
 *   the AI-edit measure-range-and-message form active instead (submitting
 *   it lands a new draft and redirects back to this same page, which then
 *   shows that draft's Approve/Discard state).
 *
 * Either way the score pane has an "Edit notes" mode for fixing notes by
 * hand (`saveEdits` below writes them to the working draft; Approve
 * publishes it as before).
 *
 * Blocking SSR load here on purpose, unlike the player at
 * `piece/[id]/+page.server.ts` -- that route's `ssr:false`/deferred-fetch
 * dance exists specifically to avoid blanking a public, frequently-opened
 * share link on a cold Backend; this is an admin-only, occasional page
 * where waiting for the Backend once is the simpler and entirely
 * acceptable trade. */
export const load: PageServerLoad = async ({ params, locals, url, fetch }) => {
	if (!locals.token) throw redirect(303, lh(`/login?redirectTo=${url.pathname}`));

	const entries = await backendJson<LibraryEntryOut[]>(locals.token, '/library/pieces', undefined, fetch);
	const entry = entries.find((e) => e.piece_id === params.id);
	if (!entry) throw error(404, m.piece_not_found());
	// `has_music`/`has_pdf` describe the *live* version, not a pending
	// draft. A track whose live version is PDF-only and that just got a
	// music file through the edit panel (ambiguous parts, so it lands here
	// as an unpublished draft) has `has_music: false` even though the draft
	// this page is about to show carries one. A draft without a music file
	// still fails below, when its file fetch does.
	if (!entry.has_music && !entry.pending_generated_version_id) {
		throw error(400, m.ai_edit_missing_files());
	}
	// A PDF isn't required to reach this page when there's a pending draft
	// (`pending_generated_version_id`) -- Part B's Tracks-tab upload path
	// routinely lands here music-only, with no PDF at all, whenever the
	// uploaded music file has ambiguous parts to confirm. Part A's own
	// producers ("Generate lyrics from PDF", AI edit) never run on a
	// PDF-less piece in the first place, so this loosening can't regress
	// either of those. `+page.svelte` uses `hasPdf` below to skip the PDF
	// pane entirely rather than render it broken/empty.
	if (!entry.has_pdf && !entry.pending_generated_version_id) {
		throw error(400, m.ai_edit_missing_files());
	}

	let isAdmin = false;
	let groupNickname: string | null = null;
	if (entry.owner_type === 'group') {
		const groups = await backendJson<GroupOut[]>(locals.token, '/groups', undefined, fetch);
		const owner = groups.find((g) => g.id === entry.owner_id);
		isAdmin = owner?.role === 'admin';
		groupNickname = owner?.nickname ?? null;
	}
	if (!isAdmin) throw error(403, m.errors_admin_required());

	// A pending draft (if any) takes priority over the live version -- it's
	// the thing that actually needs a decision. `versionId` is whichever of
	// the two this page is actually showing; `draftId` (only set in the
	// draft case) is what the template uses to decide which mode it's in.
	const draftId = entry.pending_generated_version_id;
	const versionId = draftId ?? entry.version_id;

	// Raw file content, not `backendJson` -- this is a version's music file,
	// not a JSON API response. A compressed `.mxl` (a ZIP) is unpacked to its
	// score document here, since everything downstream (the engine, the
	// part-name rewriter, the parser) takes plain MusicXML text.
	let xml: string;
	try {
		const res = await fetch(`${PUBLIC_API_BASE_URL}/library/versions/${versionId}/file`, {
			headers: { Authorization: `Bearer ${locals.token}` }
		});
		if (!res.ok) throw error(res.status, m.errors_could_not_reach_server());
		const bytes = new Uint8Array(await res.arrayBuffer());
		xml = isMxl(bytes) ? extractMusicXmlText(bytes) : new TextDecoder().decode(bytes);
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err) throw err;
		throw error(503, m.errors_could_not_reach_server());
	}

	// An OMR draft ("Generate score from PDF") gets its job's cleanup report
	// beside it: the page fetches it through `/api/omr/jobs/{id}/cleanup-report`
	// once it has drawn. A draft blocks a second job, so the piece's newest
	// job is the one that wrote this draft.
	const omrJob = entry.latest_omr_job;
	const omrJobId = draftId && entry.pending_draft_kind === 'omr' && omrJob?.status === 'done' ? omrJob.id : null;

	return {
		pieceId: params.id,
		pieceTitle: entry.title,
		groupId: entry.owner_id,
		groupNickname,
		draftId,
		isOmrDraft: Boolean(draftId) && entry.pending_draft_kind === 'omr',
		omrJobId,
		// `entry.has_pdf` reflects whichever version is actually being shown
		// (the pending draft, if any -- see `versionId` above), so this is
		// exactly whether `pdfUrl` below resolves to real bytes. `+page.svelte`
		// uses it to skip the PDF pane entirely for a music-only draft rather
		// than render one against a version with nothing there.
		hasPdf: entry.has_pdf,
		pdfUrl: `/piece/${params.id}/versions/${versionId}/pdf`,
		xml,
		saveFileName: musicXmlFileName(entry.music_file_name)
	};
};

export const actions: Actions = {
	approve: async ({ locals, fetch, request }) => {
		const form = await request.formData();
		const draftId = String(form.get('draftId') ?? '');
		if (!draftId) return fail(400, { error: m.groups_missing_track() });
		try {
			await backendFetch(
				locals.token,
				`/library/versions/${draftId}/publish`,
				{ method: 'POST', body: JSON.stringify({ seams_resolved: true }) },
				fetch
			);
		} catch (err) {
			if (err instanceof BackendApiError) return fail(err.status, { error: err.message });
			throw err;
		}
		const groupId = String(form.get('groupId') ?? '');
		// The form's own copy of the nickname keeps the clean URL
		// (`/sfcc/tracks`) without another `/groups` round trip; it only
		// ever shapes the path.
		const rawNickname = String(form.get('groupNickname') ?? '');
		const nickname = isNicknameShaped(rawNickname) ? rawNickname : null;
		throw redirect(303, lh(groupTabHref({ id: groupId, nickname }, 'tracks', '?view=admin')));
	},

	// Writes the reviewer's part-confirmation choices (built client-side by
	// `+page.svelte` via `musicxml/partNameRewriter.ts`'s
	// `applyPartNameAssignments`, on top of any unsaved note edits) into the
	// draft's music file in place, via `putDraftFile` above.
	resolveParts: async ({ params, locals, fetch, request }) => {
		const form = await request.formData();
		const draftId = String(form.get('draftId') ?? '');
		const correctedXml = String(form.get('correctedXml') ?? '');
		if (!draftId || !correctedXml) return fail(400, { error: m.groups_missing_track() });

		const failed = await putDraftFile(locals.token, fetch, draftId, correctedXml, 'corrected.musicxml');
		if (failed) return fail(failed.status, { error: failed.error });

		// Back to this same page -- the next `load()` re-fetches `xml` from
		// the now-corrected draft file, so the client-side re-parse's
		// `ambiguousParts` reflects exactly what was just resolved.
		throw redirect(303, lh(`/piece/${params.id}/review`));
	},

	// The note editor's "Save draft". On a pending draft it overwrites that
	// draft's file; on the live version it first opens the piece's working
	// draft (`POST .../working-draft` copies the live version's music + PDF,
	// or returns the open draft if one appeared meanwhile) and writes to
	// that. The live version stays untouched until Approve publishes the
	// draft, and the redirect brings this page back showing the draft with
	// its Approve/Discard bar.
	saveEdits: async ({ params, locals, fetch, request }) => {
		const form = await request.formData();
		let draftId = String(form.get('draftId') ?? '');
		const editedXml = String(form.get('editedXml') ?? '');
		const fileName = String(form.get('fileName') ?? '') || 'score.musicxml';
		if (!editedXml) return fail(400, { error: m.groups_missing_track() });

		if (!draftId) {
			try {
				const draft = await backendJson<WorkingDraftOut>(
					locals.token,
					`/library/pieces/${params.id}/working-draft`,
					{ method: 'POST' },
					fetch
				);
				draftId = draft.version.id;
			} catch (err) {
				if (err instanceof BackendApiError) return fail(err.status, { error: err.message });
				throw err;
			}
		}

		const failed = await putDraftFile(locals.token, fetch, draftId, editedXml, fileName);
		if (failed) return fail(failed.status, { error: failed.error });
		throw redirect(303, lh(`/piece/${params.id}/review`));
	},

	discard: async ({ params, locals, fetch, request }) => {
		const form = await request.formData();
		const draftId = String(form.get('draftId') ?? '');
		if (!draftId) return fail(400, { error: m.groups_missing_track() });
		try {
			await backendFetch(locals.token, `/library/versions/${draftId}/reject`, { method: 'POST' }, fetch);
		} catch (err) {
			if (err instanceof BackendApiError) return fail(err.status, { error: err.message });
			throw err;
		}
		// An OMR draft goes back to the Tracks tab: its live version is often
		// the PDF alone ("New piece from PDF"), which this page can't show,
		// and the Tracks tab is where the next "Generate score from PDF"
		// starts. The form carries the group so the clean URL needs no lookup.
		if (form.get('backToTracks') === '1') {
			const rawNickname = String(form.get('groupNickname') ?? '');
			const nickname = isNicknameShaped(rawNickname) ? rawNickname : null;
			const groupId = String(form.get('groupId') ?? '');
			throw redirect(303, lh(groupTabHref({ id: groupId, nickname }, 'tracks', '?view=admin')));
		}
		// Otherwise back to this same page, not the Tracks tab -- discarding
		// just clears the pending draft, so the piece's live version (still
		// untouched) is exactly what this page shows next, ready for
		// another AI edit if that's what's next.
		throw redirect(303, lh(`/piece/${params.id}/review`));
	},

	// "Generate lyrics from PDF" used to also live on the Tracks tab's own
	// edit panel (`groups/[id]/actions/tracks.ts`), with its own identical
	// action -- removed from there since this page's link is always
	// reachable once a track has both files, making that a redundant
	// second entry point to the exact same endpoint. This is the only
	// trigger for it now. Only shown in the template while `!data.draftId`
	// -- this endpoint always creates a new unpublished draft, never
	// touches a pending one.
	generateLyrics: async ({ params, locals, fetch }) => {
		try {
			await backendFetch(
				locals.token,
				`/library/pieces/${params.id}/generate-lyrics`,
				{
					method: 'POST',
					// Generous timeout: the Backend paces its Groq calls per
					// page against the account's real free-tier rate limit,
					// which measured ~130s end to end for a 15-page piece and
					// scales with page count; the NVIDIA fallback (for when
					// Groq's rate limit or daily quota blocks it) adds its own
					// longer per-chunk timeout on top of that on a bad day.
					signal: AbortSignal.timeout(15 * 60 * 1000)
				},
				fetch
			);
		} catch (err) {
			if (err instanceof BackendApiError) return fail(err.status, { error: err.message });
			throw err;
		}

		// Back to this same page -- it now has a pending draft, so the next
		// load shows it with Approve/Discard instead of the edit form.
		throw redirect(303, lh(`/piece/${params.id}/review`));
	},

	submitEdit: async ({ params, locals, fetch, request }) => {
		const form = await request.formData();
		const startRaw = String(form.get('measure_start') ?? '').trim();
		const endRaw = String(form.get('measure_end') ?? '').trim();
		const message = String(form.get('message') ?? '').trim();
		const measureStart = Number(startRaw);
		const measureEnd = Number(endRaw);
		if (!startRaw || !endRaw || !Number.isInteger(measureStart) || !Number.isInteger(measureEnd)) {
			return fail(400, { error: m.ai_edit_range_required() });
		}
		if (!message) {
			return fail(400, { error: m.ai_edit_message_required() });
		}

		try {
			await backendFetch(
				locals.token,
				`/library/pieces/${params.id}/edit-measures`,
				{
					method: 'POST',
					body: JSON.stringify({ measure_start: measureStart, measure_end: measureEnd, message }),
					// One real Groq call, not lyrics generation's many sequential
					// per-page ones, but still a real LLM round trip --
					// `backendFetch`'s default 20s timeout has no margin for that.
					// Same 2-minute budget `ai-edit`'s own action used.
					signal: AbortSignal.timeout(2 * 60 * 1000)
				},
				fetch
			);
		} catch (err) {
			if (err instanceof BackendApiError) return fail(err.status, { error: err.message });
			throw err;
		}

		// Back to this same page -- it now has a pending draft, so the next
		// load shows it with Approve/Discard instead of the edit form.
		throw redirect(303, lh(`/piece/${params.id}/review`));
	}
};
