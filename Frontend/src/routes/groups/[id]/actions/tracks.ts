import { fail, redirect } from '@sveltejs/kit';
import { PUBLIC_API_BASE_URL } from '$env/static/public';
import { backendFetch, backendJson, BackendApiError } from '$lib/server/backend';
import { m } from '$lib/paraglide/messages';
import { lh } from '$lib/i18n';
import { canStartJob } from '$lib/omr/jobState';
import type { LibraryEntryOut } from '$lib/server/backendTypes';
import type { Actions } from '../$types';
import { runAction } from './_shared';

type Fetch = typeof fetch;

/** POSTs the PDF (and the piece, if any) to an OMR route as multipart.
 * Raw `fetch` for the multipart body, same as `uploadTrack`. A 429 from
 * either OMR route is only ever the monthly page cap: they have no rate
 * limiter. */
async function postOmrPdf(token: string | null, fetch: Fetch, path: string, pdf: Blob, pieceId?: string): Promise<void> {
	const body = new FormData();
	body.set('file', pdf, 'score.pdf');
	if (pieceId) body.set('piece_id', pieceId);
	let res: Response;
	try {
		res = await fetch(`${PUBLIC_API_BASE_URL}${path}`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}` },
			body
		});
	} catch {
		throw new BackendApiError(503, m.errors_could_not_reach_server());
	}
	if (res.status === 429) throw new BackendApiError(429, m.groups_omr_monthly_limit());
	if (!res.ok) {
		const b = (await res.json().catch(() => ({}))) as { detail?: string };
		throw new BackendApiError(res.status, b.detail ?? m.upload_failed({ status: res.status }));
	}
}

/** `POST /omr/jobs` with the PDF and the piece it belongs to. The Backend
 * reads it in the background and saves the result as that piece's working
 * draft (`run_omr_job`); this returns as soon as the job is queued. */
async function startOmrJob(token: string | null, fetch: Fetch, pdf: Blob, pieceId: string): Promise<void> {
	await postOmrPdf(token, fetch, '/omr/jobs', pdf, pieceId);
}

export const trackActions = {
	// Admin-only. One panel, one action, for everything the Tracks tab used
	// to split across a title/composer/YouTube editor and a separate
	// default-tempo editor: title/composer/youtube_url/default_tempo_bpm go
	// to `PATCH /library/pieces/{id}` as a full replace (blank
	// composer/youtube_url/tempo clears them — same "Reset to default"
	// tempo the player uses, see `piece/[id]/+page.svelte`). A newly chosen
	// music file and/or PDF go through the same
	// upload → submit → approve → distribute chain as `uploadTrack` below,
	// so picking just one of the two file inputs replaces only that file —
	// the Backend's `upload_version` carries the untouched slot forward.
	updatePieceDetails: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		const pieceId = String(form.get('pieceId') ?? '');
		const title = String(form.get('title') ?? '').trim();
		const composer = String(form.get('composer') ?? '').trim();
		const youtubeUrl = String(form.get('youtube_url') ?? '').trim();
		const tempoRaw = String(form.get('defaultTempoBpm') ?? '').trim();
		const presentation = String(form.get('presentation') ?? '').trim();
		if (!pieceId) return fail(400, { error: m.groups_missing_track(), form: 'pieceDetails' });
		if (!title) return fail(400, { error: m.groups_upload_name_required(), form: 'pieceDetails' });
		const defaultTempoBpm = tempoRaw ? Number(tempoRaw) : null;
		if (tempoRaw && (!Number.isFinite(defaultTempoBpm) || defaultTempoBpm! <= 0)) {
			return fail(400, { error: m.groups_enter_valid_tempo(), form: 'pieceDetails' });
		}
		if (presentation && presentation !== 'score_reference' && presentation !== 'play_along') {
			return fail(400, { error: m.groups_invalid_presentation(), form: 'pieceDetails' });
		}

		const musicFile = form.get('file');
		const pdfFile = form.get('pdf_file');
		const hasMusic = musicFile instanceof File && musicFile.size > 0;
		const hasPdf = pdfFile instanceof File && pdfFile.size > 0;
		// The edit panel's file cards' "Remove" — a hidden `'1'`/`''` field per
		// slot, set only when that slot's Remove button was actually clicked
		// (see `+page.svelte`'s file-slot markup). Ignored for a slot that
		// also got a new file this same submit — picking a replacement always
		// wins over an earlier Remove click.
		const removeMusic = form.get('remove_file') === '1' && !hasMusic;
		const removePdf = form.get('remove_pdf_file') === '1' && !hasPdf;

		return runAction('pieceDetails', async () => {
			await backendFetch(
				locals.token,
				`/library/pieces/${pieceId}`,
				{
					method: 'PATCH',
					body: JSON.stringify({
						title,
						composer: composer || null,
						youtube_url: youtubeUrl || null,
						default_tempo_bpm: defaultTempoBpm,
						presentation: presentation || null
					})
				},
				fetch
			);

			if (hasMusic || hasPdf || removeMusic || removePdf) {
				const versionBody = new FormData();
				if (hasMusic) versionBody.set('file', musicFile);
				if (hasPdf) versionBody.set('pdf_file', pdfFile);
				if (removeMusic) versionBody.set('remove_file', 'true');
				if (removePdf) versionBody.set('remove_pdf_file', 'true');
				// Raw `fetch` (not `backendFetch`) for the multipart body — its
				// failures are re-thrown as `BackendApiError` so runAction's
				// catch turns them into the same `fail(status, …)` as before.
				let versionRes: Response;
				try {
					versionRes = await fetch(`${PUBLIC_API_BASE_URL}/library/pieces/${pieceId}/versions`, {
						method: 'POST',
						headers: { Authorization: `Bearer ${locals.token}` },
						body: versionBody
					});
				} catch {
					throw new BackendApiError(503, m.errors_could_not_reach_server());
				}
				if (!versionRes.ok) {
					const body = (await versionRes.json().catch(() => ({}))) as { detail?: string };
					throw new BackendApiError(versionRes.status, body.detail ?? m.upload_failed({ status: versionRes.status }));
				}
				const versionId = (await versionRes.json()).id as string;

				// Part B gap fix: a music file that TracksTab.svelte's client-side
				// re-parse flagged as having ambiguous voice parts skips the
				// one-shot publish chain below entirely and goes to `/review`
				// instead, reusing Part A's confirm-parts flow -- see that
				// component's own `gateAmbiguousUpload` doc comment for the
				// full reasoning. `skip_publish` is decided client-side before
				// this same request was ever sent, so this remains exactly one
				// Backend round trip either way.
				if (form.get('skip_publish') === '1') {
					throw redirect(303, lh(`/piece/${pieceId}/review`));
				}

				await backendFetch(locals.token, `/library/versions/${versionId}/submit`, { method: 'POST' }, fetch);
				await backendFetch(locals.token, `/library/versions/${versionId}/approve`, { method: 'POST' }, fetch);
				await backendFetch(
					locals.token,
					`/library/pieces/${pieceId}/versions/${versionId}/distribute`,
					{ method: 'POST' },
					fetch
				);
			}
		});
	},

	// Admin-only, `DELETE /library/pieces/{id}` — the whole track, not just
	// one of its files (that's the `remove_file`/`remove_pdf_file` flags on
	// `updatePieceDetails` above). Every version, distribution, annotation,
	// and markup mark on it goes with it — see the Backend's `delete_piece`
	// for exactly what that cleans up.
	deleteTrack: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		const pieceId = String(form.get('pieceId') ?? '');
		if (!pieceId) return fail(400, { error: m.groups_missing_track(), form: 'deleteTrack' });

		return runAction('deleteTrack', () =>
			backendFetch(locals.token, `/library/pieces/${pieceId}`, { method: 'DELETE' }, fetch)
		);
	},

	// Admin-only piece archive: hides a track from members and guests
	// without deleting anything (versions, markup, notes all stay). It
	// moves to the Tracks tab's collapsed "Archived" section, where
	// `restoreTrack` brings it back.
	archiveTrack: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		const pieceId = String(form.get('pieceId') ?? '');
		if (!pieceId) return fail(400, { error: m.groups_missing_track(), form: 'archiveTrack' });

		return runAction('archiveTrack', () =>
			backendFetch(locals.token, `/library/pieces/${pieceId}/archive`, { method: 'POST' }, fetch)
		);
	},

	restoreTrack: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		const pieceId = String(form.get('pieceId') ?? '');
		if (!pieceId) return fail(400, { error: m.groups_missing_track(), form: 'restoreTrack' });

		return runAction('restoreTrack', () =>
			backendFetch(locals.token, `/library/pieces/${pieceId}/restore`, { method: 'POST' }, fetch)
		);
	},

	// Admin-only, M1 step 1: "Generate score from PDF" in a track's edit
	// panel, and "Try again" on a failed run. Reads the live version's PDF
	// and starts an OMR job on the piece. The Backend would replace a
	// waiting draft with the new result, so this refuses while a job runs or
	// a draft waits (checked here, not just by the hidden button, since a
	// second tab or a double submit can still post).
	generateTrackFromPdf: async ({ request, locals, fetch }) => {
		const form = await request.formData();
		const pieceId = String(form.get('pieceId') ?? '');
		const versionId = String(form.get('versionId') ?? '');
		if (!pieceId || !versionId) return fail(400, { error: m.groups_missing_track(), form: 'generateFromPdf' });

		return runAction('generateFromPdf', async () => {
			const library = await backendJson<LibraryEntryOut[]>(locals.token, '/library/pieces', undefined, fetch);
			const entry = library.find((e) => e.piece_id === pieceId);
			if (!entry) throw new BackendApiError(404, m.groups_missing_track());
			if (!canStartJob(entry)) {
				throw new BackendApiError(
					409,
					entry.pending_generated_version_id ? m.groups_omr_draft_waiting() : m.groups_omr_busy()
				);
			}

			let pdfRes: Response;
			try {
				pdfRes = await fetch(`${PUBLIC_API_BASE_URL}/library/versions/${versionId}/pdf`, {
					headers: { Authorization: `Bearer ${locals.token}` }
				});
			} catch {
				throw new BackendApiError(503, m.errors_could_not_reach_server());
			}
			if (!pdfRes.ok) throw new BackendApiError(pdfRes.status, m.groups_omr_no_pdf());
			await startOmrJob(locals.token, fetch, await pdfRes.blob(), pieceId);
		});
	},

	// Admin-only, M1 step 1: "New piece from PDF" on the Tracks tab. Creates
	// a PDF-only piece, publishes it like `uploadTrack` so it shows on the
	// tab right away, then starts an OMR job on it. The job's draft carries
	// the same PDF forward. Over the monthly page cap it creates nothing:
	// `POST /omr/quota/check` counts the PDF's pages first, and a job still
	// refused once the piece exists (another job got in between) deletes it.
	newPieceFromPdf: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const title = String(form.get('title') ?? '').trim();
		const pdfFile = form.get('pdf_file');
		if (!title) return fail(400, { error: m.groups_upload_name_required(), form: 'newPieceFromPdf' });
		if (!(pdfFile instanceof File) || pdfFile.size === 0) {
			return fail(400, { error: m.groups_omr_pdf_required(), form: 'newPieceFromPdf' });
		}

		const uploadBody = new FormData();
		uploadBody.set('title', title);
		uploadBody.set('owner_type', 'group');
		uploadBody.set('group_id', params.id);
		const composer = String(form.get('composer') ?? '').trim();
		if (composer) uploadBody.set('composer', composer);
		uploadBody.set('pdf_file', pdfFile);

		return runAction('newPieceFromPdf', async () => {
			await postOmrPdf(locals.token, fetch, '/omr/quota/check', pdfFile);

			let uploadRes: Response;
			try {
				uploadRes = await fetch(`${PUBLIC_API_BASE_URL}/library/pieces`, {
					method: 'POST',
					headers: { Authorization: `Bearer ${locals.token}` },
					body: uploadBody
				});
			} catch {
				throw new BackendApiError(503, m.errors_could_not_reach_server());
			}
			if (!uploadRes.ok) {
				const body = (await uploadRes.json().catch(() => ({}))) as { detail?: string };
				throw new BackendApiError(uploadRes.status, body.detail ?? m.upload_failed({ status: uploadRes.status }));
			}
			const uploaded = (await uploadRes.json()) as { piece: { id: string }; version: { id: string } };
			const versionId = uploaded.version.id;

			await backendFetch(locals.token, `/library/versions/${versionId}/submit`, { method: 'POST' }, fetch);
			await backendFetch(locals.token, `/library/versions/${versionId}/approve`, { method: 'POST' }, fetch);
			await backendFetch(
				locals.token,
				`/library/pieces/${uploaded.piece.id}/versions/${versionId}/distribute`,
				{ method: 'POST' },
				fetch
			);
			try {
				await startOmrJob(locals.token, fetch, pdfFile, uploaded.piece.id);
			} catch (err) {
				if (err instanceof BackendApiError && err.status === 429) {
					await backendFetch(locals.token, `/library/pieces/${uploaded.piece.id}`, { method: 'DELETE' }, fetch).catch(
						() => undefined
					);
				}
				throw err;
			}
		});
	},

	// F5, admin-only: uploads a real track (music file, PDF, or both) and
	// immediately makes it visible on this group's Tracks tab. Posts
	// straight to the Backend rather than through `backendFetch` — that
	// helper force-sets `Content-Type: application/json` whenever a body is
	// present, but a multipart body needs the browser/fetch's own generated
	// `multipart/form-data; boundary=...` header instead. Chains
	// submit → approve → distribute on the new version automatically: the
	// uploading admin already has review authority over their own group's
	// content, so this collapses what would otherwise be 4 manual calls
	// into "upload and it's on the Tracks tab".
	uploadTrack: async ({ request, locals, fetch, params }) => {
		const form = await request.formData();
		const musicFile = form.get('file');
		const pdfFile = form.get('pdf_file');
		const hasMusic = musicFile instanceof File && musicFile.size > 0;
		const hasPdf = pdfFile instanceof File && pdfFile.size > 0;
		if (!hasMusic && !hasPdf) {
			return fail(400, { error: m.upload_provide_file_or_pdf(), form: 'uploadTrack' });
		}

		const uploadBody = new FormData();
		uploadBody.set('title', String(form.get('title') ?? ''));
		uploadBody.set('owner_type', 'group');
		uploadBody.set('group_id', params.id);
		const composer = String(form.get('composer') ?? '').trim();
		if (composer) uploadBody.set('composer', composer);
		const youtubeUrl = String(form.get('youtube_url') ?? '').trim();
		if (youtubeUrl) uploadBody.set('youtube_url', youtubeUrl);
		const defaultTempoBpm = String(form.get('default_tempo_bpm') ?? '').trim();
		if (defaultTempoBpm) uploadBody.set('default_tempo_bpm', defaultTempoBpm);
		if (hasMusic) uploadBody.set('file', musicFile);
		if (hasPdf) uploadBody.set('pdf_file', pdfFile);

		return runAction('uploadTrack', async () => {
			// Raw `fetch` (not `backendFetch`) for the multipart body — its
			// failures are re-thrown as `BackendApiError` so runAction's catch
			// turns them into the same `fail(status, …)` as before.
			let uploadRes: Response;
			try {
				uploadRes = await fetch(`${PUBLIC_API_BASE_URL}/library/pieces`, {
					method: 'POST',
					headers: { Authorization: `Bearer ${locals.token}` },
					body: uploadBody
				});
			} catch {
				throw new BackendApiError(503, m.errors_could_not_reach_server());
			}
			if (!uploadRes.ok) {
				const body = (await uploadRes.json().catch(() => ({}))) as { detail?: string };
				throw new BackendApiError(uploadRes.status, body.detail ?? m.upload_failed({ status: uploadRes.status }));
			}
			const uploaded = (await uploadRes.json()) as { piece: { id: string }; version: { id: string } };
			const versionId = uploaded.version.id;

			// Part B gap fix: same ambiguous-parts detour as `updatePieceDetails`'s
			// file-replace branch above -- see that one's comment, and
			// `TracksTab.svelte`'s `gateAmbiguousUpload`, for the full
			// reasoning. This is exactly the path the real "Odysseus and the
			// Sirens" bug shipped through (a brand-new piece, uploaded and
			// auto-published in one shot, no review step at all).
			if (form.get('skip_publish') === '1') {
				throw redirect(303, lh(`/piece/${uploaded.piece.id}/review`));
			}

			await backendFetch(locals.token, `/library/versions/${versionId}/submit`, { method: 'POST' }, fetch);
			await backendFetch(locals.token, `/library/versions/${versionId}/approve`, { method: 'POST' }, fetch);
			await backendFetch(
				locals.token,
				`/library/pieces/${uploaded.piece.id}/versions/${versionId}/distribute`,
				{ method: 'POST' },
				fetch
			);
		});
	}
} satisfies Actions;
