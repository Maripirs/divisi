/** Raw (snake_case) shapes returned by the Backend's authenticated JSON API
 * — mirrors `Backend/app/api/schemas.py`. Each route maps these to whatever
 * view shape its template wants, same convention `$lib/api/guest.ts` uses
 * for the unauthenticated guest routes. */

import type { PiecePresentation } from '$lib/pieces/types';

export type GroupRole = 'admin' | 'member';
export type VersionStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export type VersionSource = 'original' | 'modification';
export type OwnerType = 'user' | 'group';
export type OmrJobStatus = 'pending' | 'running' | 'done' | 'failed';
/** Which generator made a working draft. Mirrors `app.db.models.DraftKind`. */
export type DraftKind = 'lyrics_generation' | 'ai_edit' | 'omr';

export interface GroupOut {
	id: string;
	name: string;
	join_code: string;
	role: GroupRole;
	has_guest_password: boolean;
	description: string | null;
	/** A regular weekly rehearsal slot (e.g. weekday=2/"19:00" ->
	 * "Wednesdays at 7:00 PM") — no timezone stored, see the Backend
	 * `Group.rehearsal_weekday` doc comment for why. Both null means unset. */
	rehearsal_weekday: number | null;
	rehearsal_time: string | null;
	/** Optional clean URL handle (`divisi.maripi.net/sfcc`), lowercase.
	 * Optional here too so fixtures/older payloads without it still type. */
	nickname?: string | null;
}

/** B12: per-(group, page) visibility, replacing the old single
 * `guest_homework_visible` flag — one row per page, always all 7 (B31 added
 * `carpool`, promoted from the generic `GroupCustomPage` system, its one and
 * only template, to a built-in page like every other one here; `teams`
 * followed later as a genuinely new built-in page, not a promotion). */
export type GroupPage =
	| 'homework'
	| 'tracks'
	| 'members'
	| 'about'
	| 'responsibilities'
	| 'weekly_notes'
	| 'carpool'
	| 'teams';
export type PageAudience = 'members' | 'everyone';
/** B19: whether a shared *write* on this page requires a Saved account.
 * `anyone` (default) lets an anonymous local-only participant act;
 * `saved` makes the Backend answer a `SAVE_REQUIRED:` 403. Reads are
 * unaffected either way. F23 only consumes this gate; the admin toggle to
 * set it is out of F23 scope. */
export type PageMinIdentity = 'anyone' | 'saved';

export interface GroupPageSettingOut {
	page: GroupPage;
	enabled: boolean;
	audience: PageAudience;
	min_identity: PageMinIdentity;
}

/** One block of a custom page. `config`'s shape belongs to its `type`, see
 * `$lib/blocks/registry.ts`; `{}` for a type the Backend doesn't know. */
export interface PageBlockOut {
	id: string;
	type: string;
	config: Record<string, unknown>;
	/** What this viewer may see of people's answers, see
	 * `$lib/blocks/answers.ts`. `null` for a type nobody answers. */
	responses: Record<string, unknown> | null;
	response_count: number;
}

/** A page an admin built from blocks (M9). Same shape for guests. */
export interface CustomPageOut {
	id: string;
	group_id: string;
	title: string;
	slug: string;
	audience: PageAudience;
	min_identity: PageMinIdentity;
	blocks: PageBlockOut[];
}

/** One distinct free-text guest name pulled from a group's Responsibility
 * signups or Carpool posts/claims/interests (never a real member's own
 * account name), with how many rows across the group carry it. */
export interface KnownNameOut {
	name: string;
	count: number;
	phone: string | null;
	email: string | null;
}

/** B13: a named volunteer program inside a group (e.g. "Snack and rehearsal
 * support"), made up of reusable roles and concrete dates. */
export interface ResponsibilityRoleOut {
	id: string;
	schedule_id: string;
	name: string;
	needed_count: number;
}

export interface ResponsibilityScheduleOut {
	id: string;
	group_id: string;
	name: string;
	created_by: string;
	created_at: string;
	roles: ResponsibilityRoleOut[];
}

/** `user_id`/`email` are null for a signup admin-assigned to someone with
 * no Divisi account at all — `name` is always the display name either way
 * (the real member's name, or the free-text name the admin typed). */
export interface ResponsibilitySignupOut {
	id: string;
	user_id: string | null;
	name: string;
	email: string | null;
	created_at: string;
}

export type ResponsibilityCoverageStatus = 'underfilled' | 'covered' | 'overfilled';

export interface ResponsibilityRoleCoverageOut {
	role_id: string;
	role_name: string;
	needed_count: number;
	active_count: number;
	status: ResponsibilityCoverageStatus;
	signups: ResponsibilitySignupOut[];
}

/** B13 (multi-role-set dates): one role set attached to a date, with that
 * role set's coverage rows. A date can now carry several of these. */
export interface ResponsibilityDateScheduleGroupOut {
	schedule_id: string;
	schedule_name: string;
	roles: ResponsibilityRoleCoverageOut[];
}

export interface ResponsibilityDateOut {
	id: string;
	date: string;
	notes: string;
	locked: boolean;
	canceled: boolean;
	schedules: ResponsibilityDateScheduleGroupOut[];
}

export interface GroupMemberOut {
	user_id: string;
	email: string;
	name: string;
	role: GroupRole;
	/** Free-text context shown next to this member on the Members page,
	 * e.g. "Soprano 2, Section leader" — admin-editable, null means unset. */
	title: string | null;
	/** B19: true for a local-only participant who signed up for something
	 * but has not Saved an account yet. The roster shows an "unverified"
	 * badge for these. */
	is_anonymous: boolean;
}

export interface HomeworkOut {
	id: string;
	group_id: string;
	piece_id: string | null;
	title: string;
	range: string;
	instructions: string;
	due_date: string | null;
	created_by: string;
	created_at: string;
}

/** A group admin's dated bulletin entry — a history feed, not a single
 * running note. `note_date` is the "week of" date the entry is about,
 * distinct from `created_at` (when it was actually posted). */
export interface WeeklyNoteOut {
	id: string;
	group_id: string;
	title: string;
	body: string;
	note_date: string;
	/** Section tag, e.g. "tenor,bass"; `null` = everyone (see
	 * `$lib/notes/sections.ts`). */
	part_scope: string | null;
	created_by: string | null;
	created_at: string;
}

/** Backlog: a group's stable link list (rehearsal playlist, member portal,
 * shared drive folder, a standing join link, ...) — a small reference list,
 * not a dated feed like `WeeklyNoteOut` above. Read access rides along with
 * the group's `about` page gate rather than a page setting of its own (see
 * the Backend's `GroupResource` model docstring). */
export interface GroupResourceOut {
	id: string;
	group_id: string;
	label: string;
	url: string;
	created_by: string | null;
	created_at: string;
}

export interface SetListItemOut {
	id: string;
	piece_id: string;
	title: string;
	composer: string | null;
	/** Which files are current: changes whenever one is replaced. */
	version_id: string | null;
	has_music: boolean;
	has_pdf: boolean;
	archived: boolean;
}

/** A named, admin-ordered list of a group's pieces for the performance view. */
export interface SetListOut {
	id: string;
	group_id: string;
	name: string;
	created_at: string;
	items: SetListItemOut[];
}

export type CarpoolEventStatus = 'open' | 'locked' | 'archived';

/** B24/F28: one dated carpool occurrence on the group's built-in carpool
 * page. B31 promoted carpool from a carpool-template `GroupCustomPage` (the
 * generic system's one and only template) to a built-in `GroupPage`, so this
 * is now scoped directly to `group_id` rather than a custom page's own id.
 *
 * B26/F32: `is_standing` marks the one group-scoped, non-dated board every
 * group's carpool page now bootstraps on first view; `starts_at`/`destination_label`
 * are `null` on that row and required (never `null`) on every dated one.
 *
 * B29/F35: `destination_latitude`/`destination_longitude`/`destination_place_id`
 * are the rehearsal venue's pin, optional (most events won't have one) and
 * never privacy-rounded by the Backend (unlike a `CarpoolPostOut`'s
 * `origin_*` below): this is a fixed, admin-chosen venue, not someone's home
 * area. Rendered by `CarpoolMap.svelte`. */
export interface CarpoolEventOut {
	id: string;
	group_id: string;
	title: string;
	starts_at: string | null;
	destination_label: string | null;
	destination_latitude: number | null;
	destination_longitude: number | null;
	destination_place_id: string | null;
	is_standing: boolean;
	status: CarpoolEventStatus;
	created_by: string | null;
	created_at: string;
	updated_at: string;
}

export type CarpoolPostKind = 'driver' | 'rider';
export type CarpoolPostStatus = 'open' | 'hidden' | 'cancelled';
/** B32: which leg of the trip a post covers. `round_trip` (the default for
 * an old client that doesn't send one) matches either direction filter on
 * `GET .../posts?direction=`, alongside its own exact-direction match. */
export type CarpoolPostDirection = 'there' | 'back' | 'round_trip';
/** B29/F35: how precisely `origin_latitude`/`origin_longitude` may be
 * trusted. `approximate` (the default whenever coordinates are sent with no
 * explicit `exact`) means the Backend has already rounded them to roughly a
 * 1.1km grid server-side, regardless of what the client originally sent;
 * `exact` means the poster opted in to sharing their real pin. `null` means
 * no coordinates at all. The Frontend never rounds anything itself, it only
 * ever picks which of these to request via the "share exact location"
 * checkbox (unchecked, i.e. `approximate`, by default). */
export type CarpoolLocationPrecision = 'exact' | 'approximate';

/** B27: one seat claim against a driver's `CarpoolPost`. `user_id` is the
 * claimant (a real member or an anonymous participant, same actor shapes
 * `CarpoolPostOut.user_id` already carries).
 *
 * B34: `contact_phone`/`contact_email` are an opt-in the claimant may leave
 * so the driver post's owner can reach back, already visibility-gated by
 * the Backend (`app.services.carpool._claim_contact_phone_visible_to`/
 * `_claim_contact_email_visible_to`) before this reaches here — `null`
 * unless this viewer is the post's own owner, a group admin, or the
 * claimant themselves. Same "render whatever came back" contract as
 * `CarpoolPostOut.contact_phone`. */
export interface CarpoolSeatClaimOut {
	id: string;
	user_id: string;
	display_name: string;
	contact_phone: string | null;
	contact_email: string | null;
	created_at: string;
}

/** B30: the rider-post mirror of `CarpoolSeatClaimOut` — one driver
 * expressing interest in a rider's `CarpoolPost`. Same shape, same actor
 * possibilities (`user_id` is a real member or an anonymous participant).
 *
 * B34: same gated `contact_phone`/`contact_email` as `CarpoolSeatClaimOut`
 * above, visible to the rider post's own owner, a group admin, or the
 * interested driver themselves. */
export interface CarpoolRiderInterestOut {
	id: string;
	user_id: string;
	display_name: string;
	contact_phone: string | null;
	contact_email: string | null;
	created_at: string;
}

/** B24/F28: one member's ride offer/request against a `CarpoolEvent`.
 * `seats_total`/`seats_available`/`leave_time_text` are null for a rider
 * post; a driver post always has the first two set. `display_name` is
 * captured at post time, not resolved live from the user.
 *
 * B27: `seats_available` is now computed by the Backend from active claims
 * (no longer client-settable, see `carpool.ts`'s create/edit bodies), and
 * `claims` carries the driver post's current claimants; always empty for a
 * rider post.
 *
 * B29/F35: `origin_latitude`/`origin_longitude`/`origin_place_id` are a
 * driver/rider's home-area pin, optional (most posts won't have one).
 * `origin_precision` says how trustworthy the coordinates are; see that
 * type's own doc comment for the privacy-rounding rule. Rendered by
 * `CarpoolMap.svelte`.
 *
 * B30: `contact_phone` is already visibility-gated by the Backend
 * (`app.services.carpool.serialize_post`) before it ever reaches here —
 * `null` unless this viewer is the post's own owner, a group admin, or a
 * matched counterparty (a rider who claimed a driver's seat, or a driver
 * who expressed interest in a rider's post). The Frontend never re-derives
 * that check itself, it just renders whatever it got, same as
 * `origin_label`/`notes`. `interests` is the rider-post mirror of `claims`:
 * a rider post's active interests (always empty for a driver post, which
 * can't have interest expressed in it, same as `claims` always being empty
 * for a rider post). */
export interface CarpoolPostOut {
	id: string;
	event_id: string;
	user_id: string;
	display_name: string;
	kind: CarpoolPostKind;
	status: CarpoolPostStatus;
	direction: CarpoolPostDirection;
	origin_label: string;
	origin_latitude: number | null;
	origin_longitude: number | null;
	origin_place_id: string | null;
	origin_precision: CarpoolLocationPrecision | null;
	seats_total: number | null;
	seats_available: number | null;
	leave_time_text: string | null;
	notes: string | null;
	contact_phone: string | null;
	// B33: the email mirror of `contact_phone`, same "already visibility-
	// gated, render whatever came back" contract.
	contact_email: string | null;
	claims: CarpoolSeatClaimOut[];
	interests: CarpoolRiderInterestOut[];
	created_at: string;
	updated_at: string;
}

/** A group's standing list of teams/committees, each with a list of roles
 * (see `Backend/app/db/models.py`'s `Team`/`TeamRole`/`TeamRoleMode`/
 * `TeamSignup` and `Backend/app/api/schemas/teams.py`).
 *
 * One row under a `TeamRoleOut`: either a member's own expressed interest
 * (on an `interest`-mode role, `user_id` set, `name` resolved from the
 * account) or an admin-listed roster entry (on a `roster`-mode role,
 * `user_id` set for an actual member or `null` for someone with no Divisi
 * account at all; either way the Backend already resolved `name` for
 * display). `contact` is only ever meaningful on a roster entry (an
 * admin's optional free-text email/phone for that person); always `null`
 * on a plain interest-mode signup. */
export interface TeamSignupOut {
	id: string;
	user_id: string | null;
	name: string;
	contact: string | null;
	text_value: string | null;
	created_at: string;
}

/** One team's role/task. `mode` (`'interest'` | `'roster'`) decides how the
 * member view renders this role: `interest` is the toggleable self-signup
 * chip (unchanged, today's only pre-redesign behavior); `roster` is a
 * fixed, admin-maintained list of names with no self-signup, shown to
 * members read-only when `roster_visible_to_members` is true and skipped
 * entirely when it's false. `signup_count`/`my_signup` are safe for any
 * caller; `signups` (the full roster) is populated for an admin caller, or
 * for any caller on a `roster`-mode role with `roster_visible_to_members`
 * true. The Backend decides that (`Backend/app/services/teams.py`'s
 * `role_out`), not the Frontend. */
export interface TeamRoleOut {
	id: string;
	name: string;
	has_text_field: boolean;
	mode: 'interest' | 'roster';
	roster_visible_to_members: boolean;
	sort_order: number;
	signup_count: number;
	my_signup: TeamSignupOut | null;
	signups: TeamSignupOut[];
}

/** Member/guest-facing team shape: `contact_email`/`contact_phone` are
 * already `null` unless the admin opted to show that one to members. The
 * Backend redacts, never the Frontend. See `TeamAdminOut` for the admin's
 * own always-raw view of the same two fields.
 *
 * `visible_roster_count`/`interested_count` are deliberately public
 * aggregates (a "3 people in this team, 5 interested" social-proof line on
 * the member card), counts only, never who. `visible_roster_count` is
 * distinct people across this team's roster-mode roles that are actually
 * `roster_visible_to_members` (a hidden roster role's entries never
 * contribute); `interested_count` is distinct people across every
 * `interest`-mode role's signups. Both are always real numbers from the
 * Backend; whether either half of the line is even applicable (no roster
 * roles at all, or none `interest`-mode) is decided client-side, see
 * `TeamsTab.svelte`'s own use of these two fields. */
export interface TeamOut {
	id: string;
	name: string;
	description: string;
	contact_name: string | null;
	contact_email: string | null;
	contact_phone: string | null;
	visible_roster_count: number;
	interested_count: number;
	roles: TeamRoleOut[];
}

/** Admin-facing team shape: `contact_email`/`contact_phone` are always the
 * true stored values (never redacted), plus the two show-flags themselves
 * so the admin UI can render/edit the toggles. `GET .../teams` returns this
 * shape for an admin caller, `TeamOut` for a plain member, same route,
 * picked server-side. `visible_roster_count`/`interested_count` are the
 * same public aggregates `TeamOut` carries, see its own doc comment. */
export interface TeamAdminOut {
	id: string;
	name: string;
	description: string;
	contact_name: string | null;
	contact_email: string | null;
	contact_phone: string | null;
	contact_show_email: boolean;
	contact_show_phone: boolean;
	visible_roster_count: number;
	interested_count: number;
	roles: TeamRoleOut[];
}

export interface LibraryEntryOut {
	piece_id: string;
	title: string;
	owner_type: OwnerType;
	owner_id: string;
	/** Group pieces' clean URL short name (`/<nickname>/<slug>`), stable
	 * across renames. `null` for personal pieces. */
	slug?: string | null;
	version_id: string;
	version_status: VersionStatus;
	version_source: VersionSource;
	version_created_at: string;
	default_tempo_bpm: number | null;
	composer: string | null;
	youtube_url: string | null;
	/** Admin-set first-open presentation hint; null means the automatic
	 * pane-shape default. Mirrors `Piece.presentation`. */
	presentation: PiecePresentation | null;
	/** Computed by the Backend, never a raw storage path — see
	 * `Backend/app/api/schemas/library.py`'s `LibraryEntryOut`. */
	has_music: boolean;
	has_pdf: boolean;
	/** Original uploaded filenames, display-only — safe to expose, unlike
	 * the storage-relative paths those booleans are computed from. */
	music_file_name: string | null;
	pdf_file_name: string | null;
	/** Id of this piece's open working draft (a `status: draft`,
	 * `source: modification` `PieceVersion`), if any -- produced by either
	 * "Generate lyrics from PDF" (`app/api/routes/library/lyrics.py`) or
	 * "AI edit" (`app/api/routes/library/edit.py`), left unpublished for an
	 * admin to review at `piece/[id]/review` before it goes live.
	 * Null when nothing's pending. See `working_draft`/
	 * `pending_generated_version_id` in `Backend/app/services/pieces.py`. */
	pending_generated_version_id: string | null;
	/** What produced that waiting draft (`DraftKind`): `omr` for "Generate
	 * score from PDF", null for a hand-made one or when nothing is pending.
	 * Optional: a Backend older than the field leaves it out. */
	pending_draft_kind?: DraftKind | null;
	/** The newest OMR job ("Generate score from PDF") on this track, or
	 * null if none ever ran. Mirrors `LibraryEntryOmrJobOut`: `pages_done`
	 * / `pages_total` are set from the start of a paged run. */
	latest_omr_job: {
		id: string;
		status: OmrJobStatus;
		error_message: string | null;
		paged: boolean;
		needs_review: boolean | null;
		pages_done: number | null;
		pages_total: number | null;
	} | null;
	/** Lyrics-status indicator (Tracks tab, admin-only). `has_lyrics` is
	 * the piece's *live* version's `PieceVersion.has_lyrics`.
	 * `lyrics_pending_review` is true only when `pending_generated_version_id`
	 * is set *and* that draft's `draft_kind` is specifically
	 * `lyrics_generation` -- a pending AI-edit or OMR draft leaves this
	 * false. See `Backend/app/api/schemas/library.py`'s `LibraryEntryOut`. */
	has_lyrics: boolean;
	lyrics_pending_review: boolean;
	/** Admin-only piece archive (`Piece.archived_at`, ISO timestamp), null
	 * when active. Only ever non-null for a caller who admins the owning
	 * group: members never receive archived pieces at all. */
	archived_at: string | null;
}

/** `POST /groups/{id}/season-reset`'s response: rows deleted (or pieces
 * archived) per category, `null` for a category that wasn't selected. See
 * `Backend/app/api/schemas/groups.py`'s `SeasonResetOut`. */
export interface SeasonResetOut {
	homework: number | null;
	carpool: { events: number; posts: number; seat_claims: number; rider_interests: number } | null;
	weekly_notes: number | null;
	responsibilities: { dates: number; signups: number } | null;
	team_signups: number | null;
	archived_pieces: number | null;
}

/** One `PieceVersion`, as returned by version-lifecycle routes
 * (`POST .../generate-lyrics`, `.../submit`, `.../approve`, `.../reject`,
 * `.../publish`) -- see `Backend/app/api/schemas/library.py`'s
 * `PieceVersionOut`. Narrow: only the fields this app's frontend
 * actually reads. */
export interface PieceVersionOut {
	id: string;
	piece_id: string;
	status: VersionStatus;
	source: VersionSource;
}

/** `POST /library/pieces/{id}/working-draft`: the piece's one open working
 * draft, created from the live version on the first call (`forked_from_live`)
 * and returned as is after that. See `Backend/app/api/schemas/library.py`'s
 * `WorkingDraftOut`. */
export interface WorkingDraftOut {
	version: PieceVersionOut;
	forked_from_live: boolean;
}

/** `GET /omr/jobs/{id}`: one OMR job's status, per-page progress and
 * result links. Mirrors `Backend/app/api/schemas/omr.py`'s `OmrJobOut`. */
export interface OmrJobOut {
	id: string;
	piece_id: string | null;
	status: OmrJobStatus;
	error_message: string | null;
	musicxml_url: string | null;
	midi_url: string | null;
	paged: boolean;
	/** True when a paged merge left unresolved joins, or part linking placed
	 * a system with low confidence: the draft needs a closer review. */
	needs_review: boolean | null;
	report_url: string | null;
	cleanup_report_url: string | null;
	pages_done: number | null;
	pages_total: number | null;
	created_at: string;
	updated_at: string;
}

/** One row of `GET /omr/jobs`: the caller's own OMR jobs, newest first,
 * with the piece's title and group for the header alert.
 * `pending_generated_version_id` is the piece's waiting draft, if any.
 * Mirrors `OmrJobListItemOut`. */
export interface OmrJobListItem {
	id: string;
	status: OmrJobStatus;
	error_message: string | null;
	piece_id: string | null;
	piece_title: string | null;
	group_id: string | null;
	pending_generated_version_id: string | null;
	needs_review: boolean | null;
	pages_done: number | null;
	pages_total: number | null;
	created_at: string;
	updated_at: string;
}
