<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	import FileSlot from '$lib/components/FileSlot.svelte';
	import ConfirmButton from '$lib/components/ConfirmButton.svelte';
	import Disclosure from '$lib/components/Disclosure.svelte';
	import PieceNotesPanel from '$lib/components/PieceNotesPanel.svelte';
	import { PIECE_NOTES_VISIBLE } from '$lib/features';
	import SetListsPanel from './SetListsPanel.svelte';
	import { getPieceByTitle } from '$lib/pieces/registry';
	import { pieceAvailability, resourceCount } from '$lib/pieces/availability';
	import { parseMusicBytes } from '$lib/pieces/parseMusicBytes';
	import { withSubmitting } from '$lib/utils/enhance';
	import { omrJobs } from '$lib/stores/omrJobs.svelte';
	import { canStartJob, isActive, jobProgress, MONTHLY_LIMIT_ERROR, type OmrJobSnapshot } from '$lib/omr/jobState';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import { pieceHref } from '$lib/cleanUrls';
	import { assertUngated } from '../groupTabs';
	import type { PageData, ActionData } from '../$types';

	let { data, form, mode }: { data: PageData; form: ActionData; mode: 'member' | 'admin' } = $props();
	// This tab only ever mounts from `+page.svelte`'s non-gate branch, so
	// `data.group`/`data.user` are always genuinely defined here: see
	// `groupTabs.ts`'s `assertUngated` doc comment for why they're typed
	// optional/nullable in `PageData` at all. A one-time check at mount, not
	// a reactive read of `data` (it never meaningfully changes afterward).
	// svelte-ignore state_referenced_locally
	assertUngated(data);

	// Tracks tab (admin only): which track's row (by piece id) has its
	// title/composer/YouTube link/default-tempo/files swapped for the
	// inline edit form — one panel for the whole track, same
	// click-to-reveal pattern as the Members tab's title editor.
	let editingDetailsPieceId = $state<string | null>(null);
	// F20: which track cards have their "Piece Notes" disclosure open, so the
	// notes panel (and its list fetch) only mounts once a card is expanded.
	let notesExpanded = $state<Record<string, boolean>>({});
	let titleEditDraft = $state('');
	let composerEditDraft = $state('');
	let youtubeEditDraft = $state('');
	let tempoEditDraft = $state('');
	// F5 "Opens as": '' = automatic pane-shape default, else the admin-set
	// first-open presentation hint. See `Piece.presentation` (Backend).
	let presentationEditDraft = $state('');
	let savingDetails = $state(false);
	// F5: Tracks tab (admin only) upload form — click-to-reveal, same pattern
	// as the other create forms on this page.
	let showUploadForm = $state(false);
	let uploadingTrack = $state(false);
	// Client-side mirror of the Backend's "at least one of music/PDF"
	// validation — real enforcement stays server-side (`form?.error`
	// below), this just keeps the submit button honest before that round
	// trip.
	let uploadMusicFiles = $state<FileList | null>(null);
	let uploadPdfFiles = $state<FileList | null>(null);
	let canSubmitUpload = $derived(!!uploadMusicFiles?.length || !!uploadPdfFiles?.length);
	// Tracks tab (admin only): a whole track (every version, distribution,
	// annotation, markup mark on it) is a lot more to lose than one file
	// slot, so unlike the file Remove buttons inside the edit panel (which
	// only take effect on Save), deleting a track is its own explicit
	// click-to-confirm step (see the `ConfirmButton` in the edit panel).
	let deletingTrack = $state(false);
	// Admin-only piece archive: in-flight flags for the edit panel's
	// "Archive track" and the "Archived" section's per-row Restore.
	let archivingTrack = $state(false);
	let restoringPieceId = $state<string | null>(null);
	// M1 "Generate score from PDF" (admin only): the track whose job request
	// is in flight, and the one the last request came from, so its error
	// shows on that card. "New piece from PDF" is its own reveal form.
	let generatingPieceId = $state<string | null>(null);
	let omrRequestPieceId = $state<string | null>(null);
	let showNewFromPdfForm = $state(false);
	let newFromPdfFiles = $state<FileList | null>(null);
	let creatingFromPdf = $state(false);

	// Hand every track's latest OMR job to the shared store, which polls the
	// ones still running (`GET /omr/jobs/{id}`). `untrack` because `watch`
	// reads the store's own map; only new page data should rerun this.
	$effect(() => {
		if (mode !== 'admin') return;
		const jobs = data.tracks.flatMap((t) => (t.latest_omr_job ? [t.latest_omr_job] : []));
		untrack(() => jobs.forEach((job) => omrJobs.watch(job)));
	});

	// A polled job just finished: reload so its card shows the new draft.
	let lastSettled = omrJobs.settledCount;
	$effect(() => {
		const n = omrJobs.settledCount;
		if (n === lastSettled) return;
		lastSettled = n;
		void invalidateAll();
	});

	/** The freshest view of a track's latest job: the store's polled copy
	 * when it has one, else the page data's. */
	function liveJob(track: PageData['tracks'][number]): OmrJobSnapshot | null {
		const job = track.latest_omr_job;
		return job ? (omrJobs.get(job.id) ?? job) : null;
	}

	function progressText(job: OmrJobSnapshot): string {
		const p = jobProgress(job);
		switch (p.kind) {
			case 'queued':
				return m.groups_omr_queued();
			case 'reading':
				return m.groups_omr_reading({ page: p.page, total: p.total });
			case 'finishing':
				return m.groups_omr_finishing();
			case 'failed':
				if (p.error === MONTHLY_LIMIT_ERROR) return m.groups_omr_monthly_limit();
				return p.error ? m.groups_omr_failed({ error: p.error }) : m.groups_omr_failed_unknown();
			default:
				return m.groups_omr_working();
		}
	}

	/** "New piece from PDF": closes only on success, so a refusal (no PDF,
	 * upload error) stays readable next to what was typed. */
	const submitNewFromPdf: SubmitFunction = () => {
		creatingFromPdf = true;
		omrJobs.expect();
		return async ({ result, update }) => {
			creatingFromPdf = false;
			if (result.type === 'success') showNewFromPdfForm = false;
			await update();
		};
	};

	/** The generate/retry forms: remember which card asked so a refusal
	 * renders there, and close the edit panel once the job has started so
	 * the card face shows its progress. */
	function withOmrRequest(pieceId: string): SubmitFunction {
		return () => {
			generatingPieceId = pieceId;
			omrRequestPieceId = pieceId;
			omrJobs.expect();
			return async ({ result, update }) => {
				generatingPieceId = null;
				if (result.type === 'success' && editingDetailsPieceId === pieceId) editingDetailsPieceId = null;
				await update();
			};
		};
	}

	// `archived_at` is only ever set on an entry the caller admins (the
	// Backend never sends an archived piece to a member), so this split
	// needs no role check of its own; `mode` below still keeps the
	// "Archived" section admin-view-only.
	let activeTracks = $derived(data.tracks.filter((track) => !track.archived_at));
	let archivedTracks = $derived(data.tracks.filter((track) => !!track.archived_at));

	// Admin sees every distributed track, including ones with no practice
	// file wired up yet (so they know what still needs fixing) — a member
	// just gets nothing to look at for those, since there's nothing they
	// could do about it anyway. F5: a track is practicable either by
	// title-matching a bundled fixture (the old path) or, now, by being a
	// real Backend piece with its own music file/PDF — either is enough.
	// F43: same bundled-fallback rule as the filter above, reused so a
	// track's sort position matches what the F42 display line below says
	// it offers.
	function trackResourceCount(track: PageData['tracks'][number]): number {
		const bundled = track.has_music || track.has_pdf ? undefined : getPieceByTitle(track.title);
		return resourceCount(pieceAvailability(track.has_music, track.has_pdf, track.youtube_url, bundled));
	}

	/** Part B gap fix: a brand-new upload or a file-replace edit goes straight
	 * through Backend `tracks.ts`'s one-shot submit->approve->distribute
	 * chain with no review step at all -- exactly the path the real
	 * Odysseus-and-the-Sirens bug shipped through (5 unnamed divisi parts
	 * silently dumped into Accompaniment). Before either form's one
	 * submission goes out, re-parse the picked music file client-side with
	 * the same dispatch/heuristic the player itself uses
	 * (`parseMusicBytes`/`voicePartAssignment.ts`); if it comes back with
	 * `ambiguousParts`, flag this submission with `skip_publish` so the
	 * Backend action skips straight to `/review` for a human to confirm
	 * instead. Still exactly one request either way -- no extra round trip.
	 *
	 * Fails open on purpose: a missing file (PDF-only upload/edit), a parse
	 * error (corrupt file, unsupported format, anything) is swallowed and
	 * falls straight through to today's unchanged behavior. Correctness of
	 * this gate is nice-to-have; it must never add friction or block an
	 * upload an admin could already do today. */
	async function gateAmbiguousUpload(formData: FormData): Promise<void> {
		const file = formData.get('file');
		if (!(file instanceof File) || file.size === 0) return;
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			if (parseMusicBytes(bytes).ambiguousParts.length > 0) {
				formData.set('skip_publish', '1');
			}
		} catch {
			// Fails open -- see doc comment above.
		}
	}

	/** Same shape as `$lib/utils/enhance.ts`'s `withSubmitting` (flip a
	 * "submitting" boolean, optionally run cleanup, then `update()`), with
	 * `gateAmbiguousUpload` run first against the form's own `formData` --
	 * kept local to this file rather than folded into the shared helper
	 * since it's specific to the two forms here that carry a music file. */
	function withUploadGate(set: (value: boolean) => void, onSettled?: () => void): SubmitFunction {
		return async ({ formData }) => {
			await gateAmbiguousUpload(formData);
			set(true);
			return async ({ update }) => {
				set(false);
				onSettled?.();
				await update();
			};
		};
	}

	let visibleTracks = $derived(
		mode === 'admin'
			? activeTracks
			: // F43: most-resourced pieces first (player + reference + PDF count,
				// descending) so a member sees what they can actually do the most
				// with up top, not raw Backend order. `.sort()` on a copy (never
				// `data.tracks` itself) with no secondary key: JS's stable sort
				// keeps ties in their pre-sort relative order on its own.
				[...activeTracks.filter((track) => getPieceByTitle(track.title) || track.has_music || track.has_pdf)].sort(
					(a, b) => trackResourceCount(b) - trackResourceCount(a)
				)
	);
</script>

<SetListsPanel
	setLists={data.setLists}
	tracks={data.tracks}
	{mode}
	error={form?.form === 'saveSetList' ? form.error : undefined}
/>
{#if mode === 'admin'}
	<p class="tab-meta">{m.groups_shared_count({ count: activeTracks.length })}</p>
{/if}
{#if visibleTracks.length === 0}
	<p class="empty">{m.library_no_tracks()}</p>
{:else}
	<div class="card-grid">
	{#each visibleTracks as track (track.piece_id)}
		<!-- The bundled-registry title match is only a fallback for a
		     track with nothing of its own wired up yet — once an admin
		     uploads a real music file/PDF/reference link for it (even
		     one that happens to share a bundled piece's title, e.g.
		     "Lacrymosa"), that real content has to win, or every admin
		     edit to it would silently keep playing/showing the bundled
		     fixture instead. Real bug this fixed: the reference-audio
		     picker (F13) always showed disabled for such a track, no
		     matter what the admin set its YouTube link to. -->
		{@const bundled = track.has_music || track.has_pdf ? undefined : getPieceByTitle(track.title)}
		{@const tempoQuery = track.default_tempo_bpm ? `?defaultTempo=${track.default_tempo_bpm}` : ''}
		{@const practiceHref = bundled
			? lh(`/piece/${bundled.id}${tempoQuery}`)
			: track.has_music || track.has_pdf
				? lh(pieceHref(track, data.group, tempoQuery))
				: null}
			<!-- F42/F43: shared with the sort above via `$lib/pieces/availability`
			     so the two never drift — same has_music/has_pdf/youtube_url
			     vocabulary as the admin ✓/– badge row below, but counting the
			     bundled fixture's own player/PDF/reference too (a demo piece
			     like Lacrymosa has none of the Backend flags set, yet clearly
			     offers a player). -->
			{@const availability = pieceAvailability(track.has_music, track.has_pdf, track.youtube_url, bundled)}
			{@const availableHasPlayer = availability.hasPlayer}
			{@const availableHasReference = availability.hasReference}
			{@const availableHasPdf = availability.hasPdf}
			{@const omrJob = mode === 'admin' ? liveJob(track) : null}
			{@const omrCanStart = canStartJob({
				latest_omr_job: omrJob,
				pending_generated_version_id: track.pending_generated_version_id
			})}
		<section class="card track-card" id={`track-${track.piece_id}`}>
			<div class="track-card-row">
			<div class="track-info">
				{#if mode === 'admin' && editingDetailsPieceId === track.piece_id}
					<form
						method="POST"
						action="?/updatePieceDetails"
						enctype="multipart/form-data"
						use:enhance={withUploadGate((v) => (savingDetails = v), () => (editingDetailsPieceId = null))}
					>
						<input type="hidden" name="pieceId" value={track.piece_id} />
						<div class="edit-details-grid">
							<p class="card-eyebrow">{m.groups_edit_details_section()}</p>
							<label class="field edit-field-full">
								<span>{m.groups_upload_name()}</span>
								<input name="title" required bind:value={titleEditDraft} />
							</label>
							<label class="field">
								<span>{m.groups_upload_author()}</span>
								<input name="composer" bind:value={composerEditDraft} placeholder={m.groups_optional()} />
							</label>
							<label class="field">
								<span>{m.groups_upload_youtube()}</span>
								<input
									name="youtube_url"
									type="url"
									bind:value={youtubeEditDraft}
									placeholder={m.groups_optional()}
								/>
							</label>
							<label class="field">
								<span>{m.groups_upload_default_tempo()}</span>
								<input name="defaultTempoBpm" type="number" min="1" bind:value={tempoEditDraft} placeholder="e.g. 96" />
							</label>
							<label class="field">
								<span>{m.groups_presentation_label()}</span>
								<select name="presentation" bind:value={presentationEditDraft}>
									<option value="">{m.groups_presentation_auto()}</option>
									<option value="score_reference">{m.groups_presentation_score_reference()}</option>
									<option value="play_along">{m.groups_presentation_play_along()}</option>
								</select>
							</label>
						</div>

						<div class="edit-section">
							<p class="card-eyebrow">{m.groups_edit_attachments()}</p>

							<div class="edit-attachments-grid">
								<FileSlot
									label={m.groups_edit_music_file_label()}
									hasCurrent={track.has_music}
									currentName={track.music_file_name ?? m.groups_edit_unnamed_file()}
									currentCaption={m.groups_edit_current_music_file()}
									emptyTitle={m.groups_edit_no_music_added()}
									emptyHint={m.groups_edit_music_hint()}
									addLabel={m.groups_edit_add_music_file_button()}
									inputName="file"
									accept=".mid,.midi,.musicxml,.xml,.mxl"
									removeInputName="remove_file"
								/>

								<FileSlot
									label={m.groups_edit_pdf_file_label()}
									hasCurrent={track.has_pdf}
									currentName={track.pdf_file_name ?? m.groups_edit_unnamed_file()}
									currentCaption={m.groups_edit_current_pdf()}
									emptyTitle={m.groups_edit_no_pdf_added()}
									emptyHint={m.groups_edit_pdf_hint()}
									addLabel={m.groups_edit_add_pdf_button()}
									inputName="pdf_file"
									accept="application/pdf"
									removeInputName="remove_pdf_file"
								/>
							</div>
						</div>

						{#if form?.form === 'pieceDetails' && form?.error}
							<p class="error">{form.error}</p>
						{/if}

						<div class="edit-section">
							<div class="btn-row">
								<button type="submit" class="btn btn-primary" disabled={savingDetails}>
									{savingDetails ? m.groups_uploading() : m.action_save()}
								</button>
								<button
									type="button"
									class="text-link"
									onclick={() => (editingDetailsPieceId = null)}
									disabled={savingDetails}
								>
									{m.action_cancel()}
								</button>
							</div>

							<!-- "Review & edit": the side-by-side PDF/score page
							     (`piece/[id]/review/+page.server.ts`), always reachable
							     once a track has both files -- not gated on anything
							     having been generated first. It's where an admin picks
							     a measure range and describes an AI edit
							     (`Backend/app/api/routes/library/edit.py`), and also
							     where either AI-assisted producer's pending draft
							     (lyrics or AI edit -- both share the one-working-draft
							     slot per piece) shows up for Approve/Discard, so this
							     one link covers both states; the eyebrow below only
							     appears to flag that a draft is actually waiting.
							     Also reachable with music but no PDF yet whenever
							     `pending_generated_version_id` is set -- a
							     Tracks-tab upload with ambiguous parts and no PDF
							     (see `groups/[id]/actions/tracks.ts`'s
							     `skip_publish` redirect) needs this link to stay
							     reachable if the admin navigates away before
							     resolving it, same "pending draft" id either
							     producer sets. A plain link, not a submit, so it
							     lives inside this form without being a nested
							     `<form>` -- "Generate lyrics from PDF" used to sit
							     here too but needed its own `<form>` and has since
							     moved to the piece review page (reachable from this
							     same link) instead. -->
							{#if (track.has_music && track.has_pdf) || track.pending_generated_version_id}
								<div class="btn-row">
									{#if track.pending_generated_version_id}
										<p class="card-eyebrow">{m.groups_draft_ready_to_review()}</p>
									{/if}
									<a class="btn btn-outline" href={lh(`/piece/${track.piece_id}/review`)}>
										{m.groups_review_draft()}
									</a>
								</div>
							{/if}
						</div>
					</form>

					<!-- M1 step 1, "Generate score from PDF": OMR on the track's
					     current PDF, saved as its working draft for Review & edit.
					     Its own <form> (can't nest in the edit form above). While a
					     job runs or a draft waits the button is replaced by why:
					     a second job would overwrite that draft. -->
					{#if track.has_pdf}
						<div class="edit-section">
							{#if omrJob && isActive(omrJob.status)}
								<p class="card-note">{progressText(omrJob)}</p>
							{:else if !omrCanStart}
								<p class="card-note">{m.groups_omr_draft_waiting()}</p>
							{:else}
								<form
									method="POST"
									action="?/generateTrackFromPdf"
									use:enhance={withOmrRequest(track.piece_id)}
								>
									<input type="hidden" name="pieceId" value={track.piece_id} />
									<input type="hidden" name="versionId" value={track.version_id} />
									<div class="btn-row">
										<button
											type="submit"
											class="btn btn-outline"
											disabled={generatingPieceId !== null || savingDetails}
										>
											{generatingPieceId === track.piece_id ? m.groups_omr_starting() : m.groups_omr_generate()}
										</button>
									</div>
								</form>
								<p class="card-note">{m.groups_omr_generate_hint()}</p>
							{/if}
							{#if form?.form === 'generateFromPdf' && form?.error && omrRequestPieceId === track.piece_id}
								<p class="error">{form.error}</p>
							{/if}
						</div>
					{/if}

					<!-- Archive: hides the track from members and guests, nothing
					     deleted. Its own `<form>` (can't nest inside the edit form
					     above), and deliberately not behind a confirm step: it's
					     fully reversible from the "Archived" section below. -->
					<form
						method="POST"
						action="?/archiveTrack"
						class="edit-section"
						use:enhance={withSubmitting((v) => (archivingTrack = v), () => (editingDetailsPieceId = null))}
					>
						<input type="hidden" name="pieceId" value={track.piece_id} />
						<p class="card-note">{m.groups_archive_track_note()}</p>
						{#if form?.form === 'archiveTrack' && form?.error}
							<p class="error">{form.error}</p>
						{/if}
						<div class="btn-row">
							<button type="submit" class="btn btn-outline" disabled={archivingTrack || savingDetails}>
								{archivingTrack ? m.groups_archiving() : m.groups_archive_track()}
							</button>
						</div>
					</form>

					<!-- Delete-the-whole-track: a minimal trash icon pinned to the
					     card's top-right corner rather than a button sitting next to
					     Save — those two are one click apart and this is a much more
					     destructive action, so it shouldn't share their weight or
					     row. Its own `<form>` (can't nest inside the one above), and
					     still gated behind a click-to-confirm — the icon alone isn't
					     enough friction for something this hard to undo. Only shown
					     in edit mode, same as the rest of this panel. -->
					<div class="track-delete-corner">
						<ConfirmButton>
							{#snippet trigger(start)}
								<button
									type="button"
									class="piece-action piece-action--sm piece-action--danger"
									onclick={start}
									aria-label={m.groups_delete_track()}
									title={m.groups_delete_track()}
								>
									<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
										<path d="M3 6h18" />
										<path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
										<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
										<line x1="10" y1="11" x2="10" y2="17" />
										<line x1="14" y1="11" x2="14" y2="17" />
									</svg>
								</button>
							{/snippet}
							{#snippet confirm(cancel)}
								<form
									method="POST"
									action="?/deleteTrack"
									use:enhance={withSubmitting((v) => (deletingTrack = v), () => (editingDetailsPieceId = null))}
									class="track-delete-corner-form"
								>
									<input type="hidden" name="pieceId" value={track.piece_id} />
									<button
										type="submit"
										class="piece-action piece-action--sm piece-action--danger"
										disabled={deletingTrack}
										aria-label={m.groups_delete()}
										title={m.groups_delete_track_confirm()}
									>
										<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
											<polyline points="20 6 9 17 4 12" />
										</svg>
									</button>
									<button
										type="button"
										class="piece-action piece-action--sm"
										onclick={cancel}
										disabled={deletingTrack}
										aria-label={m.action_cancel()}
										title={m.action_cancel()}
									>
										<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
											<line x1="18" y1="6" x2="6" y2="18" />
											<line x1="6" y1="6" x2="18" y2="18" />
										</svg>
									</button>
								</form>
							{/snippet}
						</ConfirmButton>
					</div>
				{:else}
					<p class="card-title">{track.title}</p>
					{#if track.composer}
						<p class="card-meta">{track.composer}</p>
					{/if}
					{#if mode === 'admin'}
						<p class="card-meta">{m.groups_status({ status: track.version_status })}</p>
						<p class="card-meta track-contents">
							<span class:present={track.has_music}>{track.has_music ? '✓' : '–'} {m.groups_track_has_music()}</span>
							<span class:present={track.has_pdf}>{track.has_pdf ? '✓' : '–'} {m.groups_track_has_pdf()}</span>
							<span class:present={!!track.youtube_url}>
								{track.youtube_url ? '✓' : '–'} {m.groups_track_has_reference()}
							</span>
							<!-- Three states, not the binary present/absent the three
							     spans above use: a pending lyrics-generation draft gets
							     its own accent-colored look, distinct from both solid
							     "approved" and muted "no lyrics". -->
							<span
								class:present={track.has_lyrics && !track.lyrics_pending_review}
								class:pending={track.lyrics_pending_review}
							>
								{#if track.lyrics_pending_review}
									~ {m.groups_track_lyrics_pending()}
								{:else if track.has_lyrics}
									✓ {m.groups_track_lyrics_approved()}
								{:else}
									– {m.groups_track_lyrics_none()}
								{/if}
							</span>
						</p>
						<p class="card-meta">
							{track.default_tempo_bpm ? m.groups_default_tempo({ bpm: track.default_tempo_bpm }) : m.groups_default_tempo_midi()}
						</p>
						<!-- M1 step 3: the latest OMR job on the card face. Running:
						     "Reading page N of M" from the store's poll. Failed: the
						     error and a retry, unless a draft blocks it. Done with
						     its draft waiting: straight to Review & edit. -->
						{#if omrJob && isActive(omrJob.status)}
							<p class="card-meta omr-status" role="status">
								<span class="omr-status-dot" aria-hidden="true"></span>{progressText(omrJob)}
							</p>
						{:else if omrJob?.status === 'failed' && omrCanStart && track.has_pdf}
							<div class="omr-status omr-status--failed">
								<p class="error">{progressText(omrJob)}</p>
								<form
									method="POST"
									action="?/generateTrackFromPdf"
									use:enhance={withOmrRequest(track.piece_id)}
								>
									<input type="hidden" name="pieceId" value={track.piece_id} />
									<input type="hidden" name="versionId" value={track.version_id} />
									<button type="submit" class="text-link" disabled={generatingPieceId !== null}>
										{generatingPieceId === track.piece_id ? m.groups_omr_starting() : m.groups_omr_retry()}
									</button>
								</form>
							</div>
						{:else if omrJob?.status === 'done' && track.pending_draft_kind === 'omr'}
							<p class="card-meta omr-status">
								<a class="text-link" href={lh(`/piece/${track.piece_id}/review`)}>{m.groups_omr_draft_ready()}</a>
							</p>
						{/if}
						{#if form?.form === 'generateFromPdf' && form?.error && omrRequestPieceId === track.piece_id}
							<p class="error">{form.error}</p>
						{/if}
						<button
							type="button"
							class="text-link"
							onclick={() => {
								titleEditDraft = track.title;
								composerEditDraft = track.composer ?? '';
								youtubeEditDraft = track.youtube_url ?? '';
								tempoEditDraft = track.default_tempo_bpm ? String(track.default_tempo_bpm) : '';
								presentationEditDraft = track.presentation ?? '';
								editingDetailsPieceId = track.piece_id;
							}}
						>
							{m.groups_edit_details()}
						</button>
					{:else if availableHasPlayer || availableHasReference || availableHasPdf}
						<!-- F42: member card gets a compact present-only line
						     (no "–" call-outs the way the admin badge row above
						     has) so a member can tell what a piece offers without
						     opening it. Renders nothing when nothing is available
						     yet, which the `visibleTracks` filter above already
						     mostly prevents except for a bundled piece with just
						     a player and no PDF/reference. -->
						<p class="card-meta">
							{[
								availableHasPlayer ? m.groups_track_has_music() : null,
								availableHasReference ? m.groups_track_has_reference() : null,
								availableHasPdf ? m.groups_track_has_pdf() : null
							]
								.filter(Boolean)
								.join(' · ')}
						</p>
					{/if}
				{/if}
				{#if !practiceHref}
					<p class="card-note">
						{m.groups_practice_not_wired_up()}
					</p>
				{/if}
			</div>
			{#if practiceHref}
				<a class="piece-action piece-action--primary" href={practiceHref} aria-label={m.join_open_player()}>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
						<path d="M8 5v14l11-7z" />
					</svg>
				</a>
			{/if}
			</div>
			<!-- F20: expand a track to read/manage this piece's notes without
			     opening the player. -->
			{#if PIECE_NOTES_VISIBLE}
			<Disclosure
				variant="inline"
				bind:open={
					() => notesExpanded[track.piece_id] ?? false,
					(v) => (notesExpanded[track.piece_id] = v)
				}
			>
				{#snippet summary()}{m.piece_notes_title()}{/snippet}
				{#snippet children()}
					{#if notesExpanded[track.piece_id]}
						<PieceNotesPanel
							pieceId={track.piece_id}
							groupId={data.group.id}
							canManage={mode === 'admin'}
							chrome="bare"
						/>
					{/if}
				{/snippet}
			</Disclosure>
			{/if}
		</section>
	{/each}
	</div>
{/if}
{#if mode === 'admin' && archivedTracks.length > 0}
	<!-- Admin-only "Archived" section: collapsed by default, so last
	     season's repertoire stays out of the way until someone wants it
	     back. Members never get archived entries at all (see
	     `activeTracks` above). -->
	<section class="card">
		<Disclosure variant="inline">
			{#snippet summary()}{m.groups_archived_section({ count: archivedTracks.length })}{/snippet}
			{#snippet children()}
				<p class="card-note">{m.groups_archived_note()}</p>
				{#if form?.form === 'restoreTrack' && form?.error}
					<p class="error">{form.error}</p>
				{/if}
				{#each archivedTracks as track (track.piece_id)}
					<div class="list-row">
						<span>
							{track.title}
							{#if track.composer}<span class="dim"> · {track.composer}</span>{/if}
						</span>
						<form
							method="POST"
							action="?/restoreTrack"
							use:enhance={withSubmitting((v) => (restoringPieceId = v ? track.piece_id : null))}
						>
							<input type="hidden" name="pieceId" value={track.piece_id} />
							<button type="submit" class="text-link" disabled={restoringPieceId !== null}>
								{restoringPieceId === track.piece_id ? m.groups_restoring() : m.groups_restore_track()}
							</button>
						</form>
					</div>
				{/each}
			{/snippet}
		</Disclosure>
	</section>
{/if}
{#if mode === 'admin'}
	{#if showUploadForm}
		<section class="card">
			<p class="card-eyebrow">{m.groups_upload_track()}</p>
			<form
				method="POST"
				action="?/uploadTrack"
				enctype="multipart/form-data"
				use:enhance={withUploadGate((v) => (uploadingTrack = v), () => (showUploadForm = false))}
			>
				<label class="field">
					<span>{m.groups_upload_name()}</span>
					<input name="title" required />
				</label>
				<label class="field">
					<span>{m.groups_upload_author()}</span>
					<input name="composer" placeholder={m.groups_optional()} />
				</label>
				<FileSlot
					label={m.groups_edit_music_file_label()}
					hasCurrent={false}
					currentName={null}
					currentCaption={m.groups_edit_current_music_file()}
					emptyTitle={m.groups_edit_no_music_added()}
					emptyHint={m.groups_edit_music_hint()}
					addLabel={m.groups_edit_add_music_file_button()}
					inputName="file"
					accept=".mid,.midi,.musicxml,.xml,.mxl"
					bind:files={uploadMusicFiles}
				/>
				<FileSlot
					label={m.groups_edit_pdf_file_label()}
					hasCurrent={false}
					currentName={null}
					currentCaption={m.groups_edit_current_pdf()}
					emptyTitle={m.groups_edit_no_pdf_added()}
					emptyHint={m.groups_edit_pdf_hint()}
					addLabel={m.groups_edit_add_pdf_button()}
					inputName="pdf_file"
					accept="application/pdf"
					bind:files={uploadPdfFiles}
				/>
				{#if !canSubmitUpload}
					<p class="card-note">{m.upload_provide_file_or_pdf()}</p>
				{/if}
				<label class="field">
					<span>{m.groups_upload_default_tempo()}</span>
					<input name="default_tempo_bpm" type="number" min="1" placeholder="e.g. 96" />
				</label>
				<label class="field">
					<span>{m.groups_upload_youtube()}</span>
					<input name="youtube_url" type="url" placeholder={m.groups_optional()} />
				</label>
				{#if form?.form === 'uploadTrack' && form?.error}
					<p class="error">{form.error}</p>
				{/if}
				<div class="btn-row">
					<button class="btn btn-primary" type="submit" disabled={uploadingTrack || !canSubmitUpload}>
						{uploadingTrack ? m.groups_uploading() : m.groups_upload_and_share()}
					</button>
					<button
						type="button"
						class="text-link"
						onclick={() => (showUploadForm = false)}
						disabled={uploadingTrack}
					>
						{m.action_cancel()}
					</button>
				</div>
			</form>
		</section>
	{:else if showNewFromPdfForm}
		<!-- M1 step 1, "New piece from PDF": creates a PDF-only piece and
		     starts OMR on it; its card then shows the job's progress. -->
		<section class="card">
			<p class="card-eyebrow">{m.groups_omr_new_piece_title()}</p>
			<p class="card-note">{m.groups_omr_new_piece_hint()}</p>
			<form
				method="POST"
				action="?/newPieceFromPdf"
				enctype="multipart/form-data"
				use:enhance={submitNewFromPdf}
			>
				<label class="field">
					<span>{m.groups_upload_name()}</span>
					<input name="title" required />
				</label>
				<label class="field">
					<span>{m.groups_upload_author()}</span>
					<input name="composer" placeholder={m.groups_optional()} />
				</label>
				<FileSlot
					label={m.groups_edit_pdf_file_label()}
					hasCurrent={false}
					currentName={null}
					currentCaption={m.groups_edit_current_pdf()}
					emptyTitle={m.groups_edit_no_pdf_added()}
					emptyHint={m.groups_edit_pdf_hint()}
					addLabel={m.groups_edit_add_pdf_button()}
					inputName="pdf_file"
					accept="application/pdf"
					bind:files={newFromPdfFiles}
				/>
				{#if form?.form === 'newPieceFromPdf' && form?.error}
					<p class="error">{form.error}</p>
				{/if}
				<div class="btn-row">
					<button class="btn btn-primary" type="submit" disabled={creatingFromPdf || !newFromPdfFiles?.length}>
						{creatingFromPdf ? m.groups_uploading() : m.groups_omr_new_piece_submit()}
					</button>
					<button
						type="button"
						class="text-link"
						onclick={() => (showNewFromPdfForm = false)}
						disabled={creatingFromPdf}
					>
						{m.action_cancel()}
					</button>
				</div>
			</form>
		</section>
	{:else}
		<div class="btn-row">
			<button type="button" class="btn btn-outline" onclick={() => (showUploadForm = true)}>
				{m.groups_upload_track_button()}
			</button>
			<button type="button" class="btn btn-outline" onclick={() => (showNewFromPdfForm = true)}>
				{m.groups_omr_new_piece_button()}
			</button>
		</div>
	{/if}
{/if}

<style>
	.tab-meta {
		margin: -0.4rem 0 0;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	/* M1: the header OMR alert deep-links to `#track-<pieceId>`; flash the
	   card so it's clear which one (`scroll-margin-top` on `.track-card`
	   below keeps it off the top edge). */
	.track-card:target {
		animation: track-card-flash 1.6s ease-out;
	}

	@keyframes track-card-flash {
		from {
			box-shadow: 0 0 0 2px var(--accent);
		}
		to {
			box-shadow: 0 0 0 2px transparent;
		}
	}

	.omr-status {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.4rem 0.6rem;
	}

	.omr-status--failed .error {
		margin: 0;
	}

	.omr-status-dot {
		flex-shrink: 0;
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 50%;
		background: var(--accent);
		animation: omr-status-pulse 1.4s ease-in-out infinite;
	}

	@keyframes omr-status-pulse {
		50% {
			opacity: 0.35;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.omr-status-dot,
		.track-card:target {
			animation: none;
		}
	}

	.track-contents {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
	}

	.track-contents span {
		color: var(--text-muted);
	}

	.track-contents span.present {
		color: var(--text);
	}

	/* Lyrics indicator's third state: a pending draft isn't "present" (not
	   live yet) or plain "absent" (something's actually waiting on an
	   admin) -- accent color sets it apart from both. */
	.track-contents span.pending {
		color: var(--accent);
		font-weight: 600;
	}

	/* Base `.track-card` layout + `.track-info` + `.piece-action*` live in
	   shell.css as a flex row. F20 made the card a column — the original
	   info+play row (`.track-card-row`), then an optional "Piece Notes"
	   disclosure below it — so these override shell's row rules. */
	.track-card {
		position: relative;
		flex-direction: column;
		align-items: stretch;
		scroll-margin-top: 1.5rem;
	}

	.track-card-row {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	/* The track-card "Piece Notes" disclosure is `Disclosure.svelte`
	   (`variant="inline"`) — divider, chevron, and marker reset all live
	   there now. */

	/* Edit-track panel hierarchy pass: Details/Attachments/Actions read as
	   three distinct groups instead of one flat stack of fields and
	   buttons. `.edit-section` is the divider between a section and the
	   one before it (same weight as `Disclosure.svelte`'s
	   `.disclosure--inline` divider). The first section (the fields grid
	   below) never gets one since there's nothing above it to separate
	   from. */
	.edit-section {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		border-top: 1px solid var(--border);
		padding-top: 0.5rem;
	}

	/* The fields grid is the Details section -- always first, so it never
	   needs `.edit-section`'s divider. Two-up on anything wide enough for
	   it, Name always full-width since it's the piece's primary
	   identifier. */
	.edit-details-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
		gap: 0.6rem 0.8rem;
	}

	.edit-details-grid > .card-eyebrow,
	.edit-field-full {
		grid-column: 1 / -1;
	}

	/* Music file and PDF side by side -- each FileSlot is a single row
	   now (see FileSlot.svelte), so there's no reason to stack them when
	   the card has width to spare. */
	.edit-attachments-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
		gap: 0.6rem 0.8rem;
	}

	.track-delete-corner {
		position: absolute;
		top: 0.6rem;
		right: 0.6rem;
		display: flex;
		gap: 0.35rem;
	}

	.track-delete-corner-form {
		display: flex;
		gap: 0.35rem;
	}
</style>
