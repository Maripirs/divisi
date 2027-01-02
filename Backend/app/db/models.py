"""SQLAlchemy models.

Grows milestone by milestone: User (B2), Group/GroupMembership (B3),
Piece/PieceVersion/Distribution (B4), Annotation/AnnotationShare (B5).
See ../../plan.md for the agreed domain shape.
"""

import enum
import uuid
from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, Enum as SAEnum, Float, ForeignKey, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    email: Mapped[str] = mapped_column(String, unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    hashed_password: Mapped[str] = mapped_column(String, nullable=False)
    password_changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    # B19: a lazily minted "anonymous participant" (a local-only singer who
    # performed a shared action before registering). Its `email` is a
    # synthetic `anon-<uuid>@participants.divisi.invalid` value and its
    # `hashed_password` is a random string nobody knows. B21 folds one
    # anonymous row into another *guest* row in the same group when a typed
    # name matches (`find_guest_matches` / `merge_participant`); it never
    # promotes to a real account in place (that only happens by
    # registering a separate, ordinary `User` row, which a group admin can
    # then fold this row into via `POST /groups/{id}/members/{id}/merge`).
    is_anonymous: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    # The acting client's own local id (Frontend F23's localStorage profile),
    # a fallback resolver for when the `divisi_participant` cookie is lost but
    # localStorage survives. Only ever set on an anonymous participant row.
    anonymous_local_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    # M8: the site owner's layer over every group (`/admin`). Only ever set
    # directly in the database: no route, schema or script may write it.
    is_superadmin: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    # M8: created from `/admin` for someone else and never taken over by them
    # yet, i.e. its password is random and no Google sign-in has happened.
    # While true, a superadmin may issue a new set-password link; the first
    # password or Google sign-in clears it for good.
    unclaimed: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class PasswordResetToken(Base):
    """A single-use, time-limited token that sets an account's password:
    "forgot password" (1 hour), or the 7-day link a superadmin hands to a
    new group admin (`app/services/group_admin.py`). Only `token_hash`
    (SHA-256 of the raw token) is ever stored. The raw token only exists in
    the link: a forgot-password one is logged server-side (no email provider
    wired up yet, see `Backend/plan.md`), a handover one is returned once in
    the response and never logged.
    `used_at` set means the token's been spent; a null `used_at` past
    `expires_at` just means it expired unused. Old rows are never cleaned
    up (no scheduled-job runner exists in this backend yet) — an accepted
    gap, not a correctness issue, since `reset_password` re-checks
    `expires_at`/`used_at` on every attempt regardless of row age."""

    __tablename__ = "password_reset_tokens"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    token_hash: Mapped[str] = mapped_column(String, unique=True, index=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class OAuthProvider(str, enum.Enum):
    google = "google"
    apple = "apple"


class OAuthAccount(Base):
    """Links a `User` to a third-party identity (Google/Apple Sign-In) —
    scaffolded ahead of real OAuth app credentials existing (see
    `Backend/plan.md`'s Backlog): the routes that create these rows report
    themselves unconfigured/501 until `Settings.google_client_id`/
    `apple_client_id` are actually set, so this table stays empty in
    practice until then. A `User` can have both a password and one or more
    of these — sign-in method is additive, not exclusive."""

    __tablename__ = "oauth_accounts"
    __table_args__ = (UniqueConstraint("provider", "provider_user_id", name="uq_oauth_identity"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    provider: Mapped[OAuthProvider] = mapped_column(SAEnum(OAuthProvider, native_enum=False), nullable=False)
    provider_user_id: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class GroupRole(str, enum.Enum):
    admin = "admin"
    member = "member"


class Group(Base):
    __tablename__ = "groups"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String, nullable=False)
    # B6: lets a guest resolve this group's distributed pieces with no
    # login (`<frontend>/join/{join_code}`). Generated explicitly at
    # creation time (app/services/group_admin.py), not as a column default,
    # so a rare collision can be retried against the unique constraint
    # below rather than failing silently.
    join_code: Mapped[str] = mapped_column(String, unique=True, index=True, nullable=False)
    # Optional second factor on top of the join code itself, so a leaked
    # link alone doesn't hand out guest access — `None` means "no password
    # set", the group behaves exactly as it did before this existed. Stored
    # hashed via the same bcrypt helper `User.hashed_password` uses.
    guest_password_hash: Mapped[str | None] = mapped_column(String, nullable=True)
    # Free-text blurb shown on the group's Info/About page — admin-editable,
    # `None` means nothing's been written yet (not the same as an empty
    # string, though the Frontend treats both as "nothing to show").
    description: Mapped[str | None] = mapped_column(String, nullable=True)
    # A regular weekly rehearsal slot (e.g. "Wednesdays at 7pm"), so the
    # Responsibilities "Add a date" form can offer a one-click "Next
    # rehearsal" fill instead of the admin hand-computing/typing it every
    # time. Deliberately no timezone stored here — `rehearsal_time` is a
    # plain "HH:MM" wall-clock value, and "next occurrence" is always
    # computed client-side against the browser's own local clock (same
    # implicit-local-time convention the existing `datetime-local` date
    # inputs already use elsewhere on this page). `None`/`None` means no
    # regular rehearsal is set — both fields are set or cleared together,
    # never independently (see `GroupRehearsalScheduleUpdate`).
    rehearsal_weekday: Mapped[int | None] = mapped_column(nullable=True)  # 0=Monday .. 6=Sunday
    rehearsal_time: Mapped[str | None] = mapped_column(String, nullable=True)  # "HH:MM", 24h
    # Optional admin-set clean URL handle (`divisi.maripi.net/sfcc`). Stored
    # already lowercased, so the unique index is case-insensitive in effect.
    # Format and reserved-name rules live in `app.services.clean_urls`.
    # `None` means no nickname; Postgres allows any number of NULLs under a
    # unique index.
    nickname: Mapped[str | None] = mapped_column(String, unique=True, index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class GroupRequestStatus(str, enum.Enum):
    open = "open"
    approved = "approved"
    dismissed = "dismissed"


class GroupRequest(Base):
    """M8: a visitor asking for a group (`POST /group-requests`, no account
    needed), listed in `/admin` while `open`. Deliberately no FK to a user
    or a group: the email is whatever was typed, unverified."""

    __tablename__ = "group_requests"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_name: Mapped[str] = mapped_column(String, nullable=False)
    requester_name: Mapped[str] = mapped_column(String, nullable=False)
    email: Mapped[str] = mapped_column(String, nullable=False)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[GroupRequestStatus] = mapped_column(
        SAEnum(GroupRequestStatus, native_enum=False),
        nullable=False,
        default=GroupRequestStatus.open,
        server_default="open",
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class GroupMembership(Base):
    __tablename__ = "group_memberships"
    __table_args__ = (UniqueConstraint("group_id", "user_id", name="uq_group_membership"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), nullable=False)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    role: Mapped[GroupRole] = mapped_column(
        SAEnum(GroupRole, native_enum=False), nullable=False, default=GroupRole.member
    )
    # Free-text context shown next to this member on the group's Members
    # page (e.g. "Soprano 2 — Section leader") — per-membership, not
    # per-account, since the same person can hold a different role/section
    # in a different group. Admin-editable, `None` means nothing set.
    title: Mapped[str | None] = mapped_column(String, nullable=True)
    # B19: this membership was created for an anonymous participant (a
    # local-only singer). A clean audit signal for the roster badge and the
    # sweep, kept off `GroupRole` on purpose so the dozens of `== admin` /
    # `!= admin` checks a new enum value would touch stay untouched. Cleared
    # to False when the participant runs "Save across devices".
    is_guest: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class GroupPage(str, enum.Enum):
    homework = "homework"
    tracks = "tracks"
    members = "members"
    about = "about"
    responsibilities = "responsibilities"
    weekly_notes = "weekly_notes"
    # B31: promoted from the generic `GroupCustomPage` system (its one and
    # only template) to a built-in page like every other one here.
    carpool = "carpool"
    # A group's standing list of teams/committees a member can express
    # interest in helping with (see `Team`/`TeamRole`/`TeamSignup` below).
    teams = "teams"


class PageAudience(str, enum.Enum):
    members = "members"
    everyone = "everyone"


class PageMinIdentity(str, enum.Enum):
    """B19: the credential-state floor for *writing* on a page. `anyone`
    (the default, today's behavior) lets a local-only anonymous participant
    act; `saved` requires the caller to have run "Save across devices"
    first. Orthogonal to `audience`, which is about login state, not
    credential state (a conductor may want "everyone can see it, but you
    must Save before you claim a slot")."""

    anyone = "anyone"
    saved = "saved"


class GroupPageSettings(Base):
    """B12: generalizes the old `Group.guest_homework_visible` boolean into
    a per-(group, page) row for each built-in page. `enabled=False` makes a page
    unreachable via its routes for everyone but the group's admins;
    `audience` only matters while `enabled` is true, and controls whether
    the unauthenticated guest routes can reach it too (`everyone`) or it's
    members-only (`members`). Every group gets one row per page, seeded at
    creation (see `app/services/group_admin.py`) and backfilled for pre-B12
    groups by this migration."""

    __tablename__ = "group_page_settings"
    __table_args__ = (UniqueConstraint("group_id", "page", name="uq_group_page_settings"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), nullable=False)
    page: Mapped[GroupPage] = mapped_column(SAEnum(GroupPage, native_enum=False), nullable=False)
    enabled: Mapped[bool] = mapped_column(default=True, server_default="true")
    audience: Mapped[PageAudience] = mapped_column(
        SAEnum(PageAudience, native_enum=False), nullable=False, default=PageAudience.members
    )
    # B19: credential-state floor for writes on this page (see
    # `PageMinIdentity`). `anyone` is today's behavior for every existing
    # group, backfilled via server_default.
    min_identity: Mapped[PageMinIdentity] = mapped_column(
        SAEnum(PageMinIdentity, native_enum=False),
        nullable=False,
        default=PageMinIdentity.anyone,
        server_default="anyone",
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CustomPage(Base):
    """A page an admin builds from blocks, next to the built-in `GroupPage`s.
    Always on: it is deleted rather than switched off. `audience` and
    `min_identity` mean what they do on `GroupPageSettings`. `slug` is its
    address in the group (`/sfcc/<slug>`), set once from the first title and
    shared with the group's piece slugs (`app.services.clean_urls`)."""

    __tablename__ = "group_pages"
    __table_args__ = (UniqueConstraint("group_id", "slug", name="uq_group_page_slug"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    slug: Mapped[str] = mapped_column(String, nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    audience: Mapped[PageAudience] = mapped_column(
        SAEnum(PageAudience, native_enum=False),
        nullable=False,
        default=PageAudience.members,
        server_default="members",
    )
    min_identity: Mapped[PageMinIdentity] = mapped_column(
        SAEnum(PageMinIdentity, native_enum=False),
        nullable=False,
        default=PageMinIdentity.anyone,
        server_default="anyone",
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now, nullable=False
    )


class PageBlock(Base):
    """One block on a `CustomPage`. `type` is a plain string on purpose: the
    types live in `app/blocks/registry.py`, so a new one needs no migration.
    `config` is whatever that type's schema validated."""

    __tablename__ = "page_blocks"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    page_id: Mapped[str] = mapped_column(String, ForeignKey("group_pages.id"), index=True, nullable=False)
    type: Mapped[str] = mapped_column(String, nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    config: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now, nullable=False
    )


class BlockResponse(Base):
    """One person's answer to one item of a `PageBlock`: a name on a sign-up,
    a vote. Shared by every block type that takes answers. `item_id` is an id
    inside the block's `config`, and `value` whatever the type's own schema
    validated (empty when naming the item says it all). Written only while
    holding the block's row lock (`app.services.block_responses`)."""

    __tablename__ = "block_responses"
    # Also the index for reading a block's responses.
    __table_args__ = (UniqueConstraint("block_id", "item_id", "user_id", name="uq_block_response"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    block_id: Mapped[str] = mapped_column(String, ForeignKey("page_blocks.id"), nullable=False)
    item_id: Mapped[str] = mapped_column(String, nullable=False)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    value: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now, nullable=False
    )


class OwnerType(str, enum.Enum):
    user = "user"
    group = "group"


class VersionSource(str, enum.Enum):
    original = "original"
    modification = "modification"


class VersionStatus(str, enum.Enum):
    draft = "draft"
    submitted = "submitted"
    approved = "approved"
    rejected = "rejected"


class DraftKind(str, enum.Enum):
    """Which generator produced a `draft`/`modification` `PieceVersion`,
    if any -- distinguishes the three unrelated producers that all share
    the single "one open working draft per piece" slot (`working_draft`
    below), so a caller can tell e.g. a pending lyrics-generation draft
    apart from a pending AI-edit or OMR one instead of just seeing "some
    draft is pending". `None` (the column stays nullable, no member for
    it) means a plain user upload/replace -- not a generator draft at all."""

    lyrics_generation = "lyrics_generation"
    ai_edit = "ai_edit"
    omr = "omr"


class Piece(Base):
    __tablename__ = "pieces"
    __table_args__ = (UniqueConstraint("owner_id", "slug", name="uq_piece_owner_slug"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    title: Mapped[str] = mapped_column(String, nullable=False)
    owner_type: Mapped[OwnerType] = mapped_column(SAEnum(OwnerType, native_enum=False), nullable=False)
    # Polymorphic: a user id when owner_type == user, a group id when owner_type == group.
    # No FK constraint since it points at either table depending on owner_type.
    owner_id: Mapped[str] = mapped_column(String, index=True, nullable=False)
    # Admin-set (group admin, or the owner for a personal piece) starting
    # tempo the player resets to — `None` means "use the MIDI file's own
    # tempo", today's behavior unchanged. Distinct from a singer's own
    # practice-tempo preference, which stays a per-piece, per-browser
    # `localStorage` value on the Frontend, never written here.
    default_tempo_bpm: Mapped[int | None] = mapped_column(nullable=True)
    # Piece-level, not per-version: neither is a revision concern. `None`
    # means nothing set yet.
    composer: Mapped[str | None] = mapped_column(String, nullable=True)
    youtube_url: Mapped[str | None] = mapped_column(String, nullable=True)
    # Admin-set (group admin, or the owner for a personal piece) hint for how
    # the piece first presents to a viewer who has never opened it. `None`
    # means today's automatic behavior, unchanged. `"score_reference"` seeds
    # the first open onto the PDF score plus the reference recording;
    # `"play_along"` seeds it onto the play-along synth mix. First-open seed
    # only: a viewer's saved per-piece view/audio always wins over this.
    presentation: Mapped[str | None] = mapped_column(String, nullable=True)
    # Admin-only archive for a group-owned piece (e.g. last season's
    # repertoire). `None` = active. A set value hides the piece from members
    # and guests everywhere (library list, guest routes, direct access 404s,
    # see `app.services.pieces.require_piece_access`), while the group's
    # admins still see it with every version, mark, and note intact.
    # Nothing is deleted; restoring just clears this back to `None`.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Group pieces only: the piece's short name inside its group's clean URL
    # (`/sfcc/der-abend`). Generated from the title once, at creation
    # (`app.services.clean_urls.unique_piece_slug`), and never rewritten on a
    # rename, so an old link keeps working. Unique per owner (the owner id
    # is a group id whenever this is set). `None` for personal pieces.
    slug: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class PieceVersion(Base):
    __tablename__ = "piece_versions"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    piece_id: Mapped[str] = mapped_column(String, ForeignKey("pieces.id"), index=True, nullable=False)
    # Nullable so deleting the creator's account can null this out rather
    # than deleting a version the rest of the group still relies on.
    created_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    source: Mapped[VersionSource] = mapped_column(SAEnum(VersionSource, native_enum=False), nullable=False)
    status: Mapped[VersionStatus] = mapped_column(
        SAEnum(VersionStatus, native_enum=False), nullable=False, default=VersionStatus.draft
    )
    # Nullable: a version can be PDF-only, with no playable music file at
    # all. At least one of `file_path`/`pdf_file_path` is required — that
    # rule lives at the API layer (upload_piece/upload_version), not a DB
    # constraint, matching this codebase's general style of keeping DB
    # constraints minimal.
    file_path: Mapped[str | None] = mapped_column(String, nullable=True)
    pdf_file_path: Mapped[str | None] = mapped_column(String, nullable=True)
    # Original uploaded filenames, purely for display (e.g. the Tracks
    # tab's edit panel showing "PDF: lacrymosa.pdf" next to "Replace") —
    # `file_path`/`pdf_file_path` are storage-relative, uuid-named paths,
    # never the name a human recognizes.
    file_name: Mapped[str | None] = mapped_column(String, nullable=True)
    pdf_file_name: Mapped[str | None] = mapped_column(String, nullable=True)
    # True when `file_path` is a MusicXML-family file (not MIDI, not
    # PDF-only) that actually carries non-empty lyric text on at least one
    # note -- see `app.lyrics.inject.has_any_lyrics`. Drives the Tracks
    # tab's lyrics-status indicator (`LibraryEntryOut.has_lyrics`, the
    # *live* version's value). Not nullable: every `add_version()`/
    # `create_piece_with_version()` call site computes this explicitly
    # rather than leaving it to silently default.
    has_lyrics: Mapped[bool] = mapped_column(nullable=False, default=False, server_default="false")
    # Which generator produced this version, when it's a generator draft
    # -- see `DraftKind`. `None` for a plain user upload/replace, or for
    # any version predating this column.
    draft_kind: Mapped[DraftKind | None] = mapped_column(
        SAEnum(DraftKind, native_enum=False), nullable=True
    )
    reviewed_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # B17: the editor's "Publish as live version" gate is client-side (every
    # OMR seam marked resolved in localStorage). The Backend can't verify
    # that, so it just records the single acknowledgement the publish call
    # carried — `None` until the working draft has been published at least
    # once through that flow. Audit trail, nothing reads it back.
    seams_resolved_ack: Mapped[bool | None] = mapped_column(nullable=True)


class Distribution(Base):
    __tablename__ = "distributions"
    __table_args__ = (UniqueConstraint("piece_version_id", "group_id", name="uq_distribution"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    piece_version_id: Mapped[str] = mapped_column(String, ForeignKey("piece_versions.id"), nullable=False)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    distributed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Annotation(Base):
    """Attaches to the logical `Piece`, not a specific version, so it carries
    forward across versions. Private to its owner by default; visible to a
    peer only via an explicit `AnnotationShare`."""

    __tablename__ = "annotations"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    piece_id: Mapped[str] = mapped_column(String, ForeignKey("pieces.id"), index=True, nullable=False)
    position: Mapped[str] = mapped_column(String, nullable=False)
    content: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class AnnotationShare(Base):
    __tablename__ = "annotation_shares"
    __table_args__ = (
        UniqueConstraint("annotation_id", "shared_with_user_id", name="uq_annotation_share"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    annotation_id: Mapped[str] = mapped_column(String, ForeignKey("annotations.id"), nullable=False)
    shared_with_user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class PieceMarkupMark(Base):
    """A piaScore-style freehand mark drawn directly on
    one page of a piece's PDF — distinct from `Annotation` (a single text
    note at one score position, no drawing involved). Every mark is scoped
    `scope`: a `personal` mark belongs to its creator; a `group` mark lives
    on a group-owned piece's shared layer and is co-edited by any admin of
    that group (see `scope` below).

    `x`/`y`/`points` are fractions of the PDF page's own rendered *width*
    (both axes, not width/height respectively — so 1 unit means the same
    physical length horizontally and vertically, keeping a stroke's
    thickness, stamp size, and text size undistorted regardless of the page's aspect
    ratio) — never raw pixels, so a mark stays correctly positioned
    regardless of zoom level or the viewing device's resolution. `y` can
    exceed 1.0 for a page taller than it is wide.
    """

    __tablename__ = "piece_markup_marks"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    # Creator / last editor. Always set. For a `group`-scoped mark this is
    # audit-only (any admin of the owning group may edit it), not a
    # permission check.
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    piece_id: Mapped[str] = mapped_column(String, ForeignKey("pieces.id"), index=True, nullable=False)
    # "personal" (only the creator sees / edits it) or "group" (the shared
    # layer on a group-owned piece, co-edited by any admin of that group).
    # Plain string validated by a Pydantic enum at the API layer, same as
    # `kind` below.
    scope: Mapped[str] = mapped_column(
        String, nullable=False, server_default="personal", default="personal"
    )
    page_number: Mapped[int] = mapped_column(Integer, nullable=False)  # 1-indexed, matches pdf.js
    kind: Mapped[str] = mapped_column(String, nullable=False)  # "stroke" | "stamp" | "text"
    color: Mapped[str] = mapped_column(String, nullable=False)  # CSS hex color

    # Stroke-only (kind == "stroke"):
    width: Mapped[float | None] = mapped_column(Float, nullable=True)  # fraction of page width
    points: Mapped[list | None] = mapped_column(JSON, nullable=True)  # [[x, y], ...]

    # Stamp-only (kind == "stamp"): a fixed symbol (breath mark, accent, ...)
    # placed at one point. `stamp_type` is a plain string, not an enum, so
    # the Frontend's stamp palette can grow without a migration.
    stamp_type: Mapped[str | None] = mapped_column(String, nullable=True)
    x: Mapped[float | None] = mapped_column(Float, nullable=True)
    y: Mapped[float | None] = mapped_column(Float, nullable=True)

    # Text-only (kind == "text"): inline score text placed at `x`/`y`.
    text: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Cue-only (kind == "cue", B18): milliseconds into the piece's reference
    # recording that tapping this marker seeks to. Positioned like a stamp
    # (`x`/`y`/`page_number`). Null for every other kind.
    time_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Null for a mark on a PDF page (everything above describes that case).
    # Set for a mark drawn on the engraved score, which reflows with zoom and
    # screen width and so has no fixed page: `{"measure", "staff", "fx",
    # "span"}` says which measure (0-based, file order) and voice part the
    # mark hangs on, and `x`/`y`/`points` become offsets from that anchor,
    # in units of 120 staff spaces. The Frontend owns the geometry (see
    # `$lib/components/score/scoreMarkup.ts`); `page_number` is just the
    # 1-based measure.
    anchor: Mapped[dict | None] = mapped_column(JSON(none_as_null=True), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class SetList(Base):
    """A named, admin-ordered list of a group's pieces ("Spring concert"),
    opened as the full-screen performance view. A group can have several.
    Readable by every member; only admins create or change one."""

    __tablename__ = "set_lists"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    # Nullable so deleting the creator's account can null this out rather
    # than deleting the list out from under the rest of the group.
    created_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class SetListItem(Base):
    """One piece's place in a `SetList`. The same piece may appear twice
    (an encore). Rows go when their piece is deleted; an archived piece keeps
    its row but is hidden from members, like everywhere else."""

    __tablename__ = "set_list_items"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    set_list_id: Mapped[str] = mapped_column(String, ForeignKey("set_lists.id"), index=True, nullable=False)
    piece_id: Mapped[str] = mapped_column(String, ForeignKey("pieces.id"), index=True, nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)


class Homework(Base):
    """B9: a group admin's assignment to their members — a piece (optional;
    a homework entry can exist before a piece is picked), a range/label,
    instructions, and a due date. Unrelated to `PieceVersion.status` (B4);
    an assignment can point at any piece regardless of its review state."""

    __tablename__ = "homework"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    piece_id: Mapped[str | None] = mapped_column(String, ForeignKey("pieces.id"), index=True, nullable=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    range: Mapped[str] = mapped_column(String, nullable=False)
    instructions: Mapped[str] = mapped_column(String, nullable=False, default="")
    due_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Nullable so deleting the creator's account can null this out rather
    # than deleting the assignment out from under the rest of the group.
    created_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class WeeklyNote(Base):
    """A group admin's dated bulletin entry (e.g. "week of Sept 1: no
    rehearsal, retreat instead") — a history feed, not a single running
    note, so members can scroll back through past weeks' entries.
    `note_date` is the admin-set "week of" date this entry is about,
    distinct from `created_at` (when it was actually posted)."""

    __tablename__ = "weekly_notes"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    body: Mapped[str] = mapped_column(String, nullable=False, default="")
    note_date: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # Which sections this note is for, same canonical "tenor,bass" format as
    # `PieceRehearsalNote.part_scope` (see `app/services/part_scope.py`).
    # `None` = everyone.
    part_scope: Mapped[str | None] = mapped_column(String, nullable=True)
    # Nullable so deleting the creator's account can null this out rather
    # than deleting the note out from under the rest of the group.
    created_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class PieceRehearsalNoteKind(str, enum.Enum):
    pronunciation = "pronunciation"
    rhythm = "rhythm"
    breath = "breath"
    dynamics = "dynamics"
    entrance = "entrance"
    page_turn = "page_turn"
    other = "other"


class PieceRehearsalNote(Base):
    """B16: a durable, group-wide rehearsal reminder shown in a piece's
    Rehearsal Notes section (e.g. "sopranos: lift off beat 3 on p.4",
    "watch the tenor entrance at m.52"). Outlives the weekly note it may
    have started life as, so it stays put next to the music rather than
    scrolling away with the week. Distinct from `Annotation` /
    `PieceMarkupMark` (marks drawn on the PDF itself) and from
    `WeeklyNote` (a dated bulletin members scroll back through)."""

    __tablename__ = "piece_rehearsal_notes"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    piece_id: Mapped[str] = mapped_column(String, ForeignKey("pieces.id"), index=True, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False, default=PieceRehearsalNoteKind.other.value)
    title: Mapped[str | None] = mapped_column(String, nullable=True)
    body: Mapped[str] = mapped_column(String, nullable=False, default="")
    page_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    measure_label: Mapped[str | None] = mapped_column(String, nullable=True)
    part_scope: Mapped[str | None] = mapped_column(String, nullable=True)
    # Nullable so deleting the creator's account can null this out rather
    # than deleting the note out from under the rest of the group.
    created_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    # Backlog: "promote a weekly note into a durable rehearsal note". Set
    # only by `POST /weekly-notes/{id}/promote` (`app/api/routes/
    # weekly_notes.py`), never by the plain create route. Nullable and left
    # dangling (not nulled out) if the source `WeeklyNote` is later deleted:
    # unlike `created_by` (a live account another table still needs to
    # resolve for display), this is a one-time provenance breadcrumb with no
    # DB-level cascade in this codebase's style (see `Homework.piece_id`'s
    # own "no DB-level cascade, cleaned up by hand where it matters" norm) —
    # a note that outlived its source is exactly the point of promoting it,
    # so a stale id here is harmless, never dereferenced for anything but an
    # optional "promoted from" display.
    source_weekly_note_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("weekly_notes.id"), index=True, nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class GroupResource(Base):
    """A group admin's stable link list (rehearsal playlist, member portal,
    shared drive folder, a standing join link, ...) — a small reference
    table, not a feed: unlike `WeeklyNote`, there's no dated "week of"
    concept here, just a durable label+url pair members can come back to.
    Read access rides along with the group's existing `about` page gate
    (`GroupPageSettings`) rather than a new `GroupPage` value of its own,
    the same reuse `PieceRehearsalNote`'s list route already makes against
    `weekly_notes` — one more toggleable page wasn't worth a migration plus
    admin-UI surface for what's meant to live on the Info/About tab anyway.
    Ordered by `created_at` (oldest first) on read, same as
    `PieceRehearsalNote`: a stable reference list a member scans top to
    bottom, not a bulletin feed read newest-first."""

    __tablename__ = "group_resources"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    label: Mapped[str] = mapped_column(String, nullable=False)
    url: Mapped[str] = mapped_column(String, nullable=False)
    # Nullable so deleting the creator's account can null this out rather
    # than deleting the resource out from under the rest of the group, same
    # convention as `WeeklyNote.created_by`.
    created_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ResponsibilitySchedule(Base):
    """B13: a named, reusable set of roles (e.g. "Sunday cantors") that
    individual one-off dates get added to. Scoped down hard from the
    original proposal doc (no longer in the repo, see plan.md's own
    history): no `recurrence_rule`/lazy generation (no scheduled-job
    runner exists in this backend yet), so every date is created
    explicitly by an admin."""

    __tablename__ = "responsibility_schedules"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    # Nullable so deleting the creator's account can null this out rather
    # than deleting the schedule out from under the rest of the group.
    created_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ResponsibilityRole(Base):
    """A role definition within a schedule (e.g. "Cantor", `needed_count`=1).
    Kept as its own entity rather than inlined on `ResponsibilityDate` so the
    same role list is reused across every date added to the schedule instead
    of being redefined per date."""

    __tablename__ = "responsibility_roles"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    schedule_id: Mapped[str] = mapped_column(
        String, ForeignKey("responsibility_schedules.id"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String, nullable=False)
    needed_count: Mapped[int] = mapped_column(default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ResponsibilityDate(Base):
    """One calendar date on a group's Responsibilities page. Belongs to one
    or more schedules (shown in the UI as "role sets") via
    `ResponsibilityDateSchedule`, so a single date can carry several role
    sets at once, with coverage rolled up across all of them. `locked`
    blocks member self-signup/self-removal (admins bypass it either way);
    `canceled` marks a date inactive without deleting its signup history."""

    __tablename__ = "responsibility_dates"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    date: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    notes: Mapped[str] = mapped_column(String, nullable=False, default="")
    locked: Mapped[bool] = mapped_column(default=False, server_default="false")
    canceled: Mapped[bool] = mapped_column(default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ResponsibilityDateSchedule(Base):
    """Join row binding one `ResponsibilityDate` to one
    `ResponsibilitySchedule` (a "role set" in the UI). A date carries one
    row per role set attached to it, and its coverage view is rolled up
    across every attached role set's roles. `created_at` drives the display
    order of the role-set groups shown under a date. No DB-level cascade
    (same as the rest of this codebase), so detaching a role set, or
    deleting a date/schedule, cleans these rows up by hand in the routes.
    The unique constraint keeps the same role set from being attached to a
    date twice."""

    __tablename__ = "responsibility_date_schedules"
    __table_args__ = (
        UniqueConstraint("date_id", "schedule_id", name="uq_responsibility_date_schedule"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    date_id: Mapped[str] = mapped_column(
        String, ForeignKey("responsibility_dates.id"), nullable=False
    )
    schedule_id: Mapped[str] = mapped_column(
        String, ForeignKey("responsibility_schedules.id"), index=True, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ResponsibilitySignup(Base):
    """One member (or, admin-assigned only, one *named but unenrolled*
    volunteer) covering one role on one date. Unique per (date, role, user)
    so a real member re-signing up is a no-op collision rather than a
    duplicate row; nothing stops the same user covering *different* roles on
    the same date, or a role having more signups than `needed_count` (that's
    exactly what "overfilled" coverage means).

    `user_id`/`guest_name` are mutually exclusive: a self- or admin-signed-up
    real member has `user_id` set and `guest_name` null; an admin covering a
    slot with someone who isn't a group member at all (a parent, a hired
    accompanist, ...) has `user_id` null and `guest_name` set instead — no
    account required. The unique constraint above only ever fires for the
    `user_id` case (Postgres treats NULLs as distinct), so nothing stops two
    identical `guest_name`s on the same (date, role) — an accepted gap, not
    worth a name-collision check for what's just a display label."""

    __tablename__ = "responsibility_signups"
    __table_args__ = (
        UniqueConstraint("date_id", "role_id", "user_id", name="uq_responsibility_signup"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    date_id: Mapped[str] = mapped_column(String, ForeignKey("responsibility_dates.id"), nullable=False)
    role_id: Mapped[str] = mapped_column(String, ForeignKey("responsibility_roles.id"), index=True, nullable=False)
    user_id: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    guest_name: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class OmrJobStatus(str, enum.Enum):
    pending = "pending"
    running = "running"
    done = "done"
    failed = "failed"


class OmrJob(Base):
    """B8: tracks one OMR (optical music recognition) attempt on an
    uploaded scanned-score file, run via `app/jobs/omr_jobs.py`'s
    background task. `POST /omr/jobs/{id}/import` (`app/api/routes/omr.py`)
    can turn a `done` job's result into a real library entry on demand.

    `piece_id` is optional: when a job is started against an existing
    track (the Tracks tab's "Generate music from PDF" button), the runner
    auto-imports the finished result as a *draft* `PieceVersion` on that
    piece — no explicit import call, and no submit/approve/distribute."""

    __tablename__ = "omr_jobs"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    # No FK-level cascade (this codebase keeps DB constraints minimal); a
    # deleted piece just leaves its jobs pointing at a gone id, harmless.
    piece_id: Mapped[str | None] = mapped_column(String, ForeignKey("pieces.id"), index=True, nullable=True)
    status: Mapped[OmrJobStatus] = mapped_column(
        SAEnum(OmrJobStatus, native_enum=False), nullable=False, default=OmrJobStatus.pending
    )
    source_file_path: Mapped[str] = mapped_column(String, nullable=False)
    result_musicxml_path: Mapped[str | None] = mapped_column(String, nullable=True)
    result_midi_path: Mapped[str | None] = mapped_column(String, nullable=True)
    error_message: Mapped[str | None] = mapped_column(String, nullable=True)
    # B16: a multi-page PDF is transcribed page-by-page and re-merged
    # (`app/omr/paged.py`). `needs_review` is set when the pages didn't
    # all merge into one segment, so `result_musicxml_path` is only a
    # provisional guess across the unresolved page joins.
    # `paged_report_path` points at the stored `paged-report.json`.
    paged: Mapped[bool] = mapped_column(default=False, server_default="false")
    needs_review: Mapped[bool | None] = mapped_column(nullable=True)
    paged_report_path: Mapped[str | None] = mapped_column(String, nullable=True)
    # B17: best-effort per-page progress for the Tracks-tab "page X of Y"
    # readout while a paged job runs. `run_omr_job` sets `pages_done = 0`
    # and `pages_total` as it starts the paged loop, then `run_omr_paged`'s
    # `on_page_done` callback bumps `pages_done` and commits after each
    # page. Both null for a single-run job or one that hasn't reached the
    # paged loop yet.
    pages_done: Mapped[int | None] = mapped_column(nullable=True)
    pages_total: Mapped[int | None] = mapped_column(nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class OmrWorkerUsage(Base):
    """One request the Cloud Run OMR worker accepted for processing, i.e.
    one it billed for: the ledger the monthly page cap counts from
    (`app/omr/quota.py`), written by `app/omr/worker.py`.

    Never deleted with a piece or a job, which is the point: counting from
    `omr_jobs` let a deleted piece hand its pages back to the month.
    `job_id` is the job that sent it, kept as a plain indexed id with no
    FK, so deleting the job leaves the row (and the id, for the record)
    in place without any cascade rule. `kind` is `page` (one page of a
    paged job), `single` (a single-run job), `rerun` (a page rerun) or
    `other` (sent outside a job). `pages` is the pages in the upload: 1
    for a page or an image."""

    __tablename__ = "omr_worker_usage"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    sent_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now(), index=True, nullable=False
    )
    job_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    pages: Mapped[int] = mapped_column(Integer, nullable=False)


class CarpoolEventStatus(str, enum.Enum):
    open = "open"
    locked = "locked"
    archived = "archived"


class CarpoolEvent(Base):
    """B24: one dated carpool occurrence on the group's carpool board.
    `status` gates member writes (`app/api/routes/carpool.py`): `open`
    accepts new posts and post edits, `locked`/`archived` both reject them
    (an admin still bypasses either state, same admin-always-wins
    convention as Responsibilities' `locked` dates). No lat/lng: MVP is
    label-only, no map (plan.md's B24).

    B26: `is_standing` marks the one group-scoped, non-dated board that's
    always there for regular rehearsals (`starts_at`/`destination_label`
    both `None`), lazily get-or-created by `app.services.carpool.
    get_or_create_standing_event` rather than admin-created. Everything
    `create_event` makes is still the dated shape (`is_standing = False`,
    both fields required). `starts_at`/`destination_label` are nullable at
    the schema level only so the standing row can exist; `CarpoolEventCreate`
    still requires both, unchanged.

    B29: `destination_latitude`/`destination_longitude`/`destination_place_id`
    are the venue pin. Unlike `CarpoolPost.origin_*` below, these are never
    rounded or otherwise fuzzed: a rehearsal venue is a public address, not
    a rider's home, so there's no privacy reason to degrade it. All three
    stay nullable, since the free-text `destination_label` alone is still a
    valid, mapless carpool board: a map only ever shows once something
    actually has a pin.

    B31: carpool was originally scoped to a carpool-template
    `GroupCustomPage` row (`page_id`). That generic system was dropped and
    carpool promoted to a built-in `GroupPage`, so this now scopes directly
    to the owning `Group` via `group_id` (migration `a5f3d8c1e6b4` backfilled
    every existing event from its old page's `group_id`)."""

    __tablename__ = "carpool_events"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    starts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    destination_label: Mapped[str | None] = mapped_column(String, nullable=True)
    destination_latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    destination_longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    destination_place_id: Mapped[str | None] = mapped_column(String, nullable=True)
    is_standing: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    status: Mapped[CarpoolEventStatus] = mapped_column(
        SAEnum(CarpoolEventStatus, native_enum=False),
        nullable=False,
        default=CarpoolEventStatus.open,
        server_default="open",
    )
    # Nullable so deleting the creator's account can null this out rather
    # than deleting the event out from under the rest of the group (same
    # convention as `WeeklyNote.created_by`).
    created_by: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class CarpoolPostKind(str, enum.Enum):
    driver = "driver"
    rider = "rider"


class CarpoolPostDirection(str, enum.Enum):
    """B32: which leg of a rehearsal/concert trip a post covers. Lets a
    driver post "I'm driving to rehearsal" separately from "I can bring
    people home after" — exactly the case where a driver and rider end up
    splitting the two legs (drives over, catches a ride home)."""

    there = "there"
    back = "back"
    round_trip = "round_trip"


class CarpoolPostStatus(str, enum.Enum):
    open = "open"
    hidden = "hidden"
    cancelled = "cancelled"


class CarpoolLocationPrecision(str, enum.Enum):
    """B29: how faithfully `CarpoolPost.origin_latitude`/`_longitude`
    represent a poster's real location. `approximate` is the default
    whenever coordinates are provided at all (see `CarpoolPostCreate`/
    `Update`'s validators) and gets server-side rounded to 2 decimal places
    (~1.1km) before it's ever written, since a rider's home is a real
    person's address, not a venue. `exact` is an explicit opt-in (e.g. "meet
    at this specific corner") and is stored unrounded. Only meaningful when
    coordinates are actually set; `None` otherwise."""

    exact = "exact"
    approximate = "approximate"


class CarpoolPost(Base):
    """B24: one member's ride offer/request against a `CarpoolEvent`.
    `user_id` is required (not nullable, unlike `ResponsibilitySignup`'s
    guest_name carve-out): join-link guest and anonymous-participant
    carpool writes are explicitly deferred (see GROUP_PAGES_CARPOOL_PLAN.md
    and plan.md's B24), so every post traces to a real member. `display_name`
    is captured at post time rather than resolved from `user` at read time,
    so a later name change doesn't rewrite history.

    B29: `origin_latitude`/`origin_longitude`/`origin_place_id` are the
    optional pin behind the still-required free-text `origin_label`. This is
    a real person's approximate home or meeting point, so it's privacy-
    sensitive in a way `CarpoolEvent.destination_*` is not: `origin_precision`
    records whether the coordinates were deliberately rounded
    (`approximate`, the default whenever coordinates are set) or given
    exactly (`exact`, an explicit opt-in). The rounding itself happens
    server-side at write time (`app/api/routes/carpool.py`), never trusting
    the client to have already done it."""

    __tablename__ = "carpool_posts"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    event_id: Mapped[str] = mapped_column(String, ForeignKey("carpool_events.id"), index=True, nullable=False)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    display_name: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[CarpoolPostKind] = mapped_column(SAEnum(CarpoolPostKind, native_enum=False), nullable=False)
    status: Mapped[CarpoolPostStatus] = mapped_column(
        SAEnum(CarpoolPostStatus, native_enum=False),
        nullable=False,
        default=CarpoolPostStatus.open,
        server_default="open",
    )
    origin_label: Mapped[str] = mapped_column(String, nullable=False)
    origin_latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    origin_longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    origin_place_id: Mapped[str | None] = mapped_column(String, nullable=True)
    origin_precision: Mapped[CarpoolLocationPrecision | None] = mapped_column(
        SAEnum(CarpoolLocationPrecision, native_enum=False), nullable=True
    )
    # B32: which leg of the trip this post covers. Defaults (and
    # server-defaults, for the backfill) to `round_trip` — the closest match
    # to every pre-B32 post, which didn't distinguish legs at all.
    direction: Mapped[CarpoolPostDirection] = mapped_column(
        SAEnum(CarpoolPostDirection, native_enum=False),
        nullable=False,
        default=CarpoolPostDirection.round_trip,
        server_default="round_trip",
    )
    # Null for a rider post (seat counts don't apply); a driver post always
    # has this set (`CarpoolPostCreate` validates this at the schema layer).
    # B27: `seats_available` used to live here too, a plain number a driver
    # typed in with no relationship to anything real. Dropped once
    # `CarpoolSeatClaim` existed to make it a lie waiting to happen (the
    # driver says "2 open" while 3 people have actually claimed) — it's
    # now computed on read (`app.services.carpool.seats_available_for`).
    seats_total: Mapped[int | None] = mapped_column(Integer, nullable=True)
    leave_time_text: Mapped[str | None] = mapped_column(String, nullable=True)
    notes: Mapped[str | None] = mapped_column(String, nullable=True)
    # B30: an opt-in phone number for coordinating off-app once a real match
    # exists. Unlike `origin_*`, there's no rounding/precision story here:
    # a phone number can't be "approximated". Instead it's gated entirely at
    # *read* time by who's asking (`app.services.carpool.serialize_post`) —
    # the post's own owner, a group admin, or (for a driver post) a rider
    # who's claimed a seat / (for a rider post) a driver who's expressed
    # interest (`CarpoolRiderInterest` below) see the real value; everyone
    # else gets `None` back from `CarpoolPostOut.contact_phone`, never the
    # raw column. Format is loosely validated at the schema layer
    # (`CarpoolPostCreate`/`Update`), not here.
    contact_phone: Mapped[str | None] = mapped_column(String, nullable=True)
    # B33: the email mirror of `contact_phone` just above, same opt-in,
    # same read-time visibility gate (`app.services.carpool.
    # _contact_email_visible_to`, the sibling of `_contact_phone_visible_to`),
    # `None` unless the caller is the post's own owner, a group admin, or a
    # matched counterparty. Unlike the phone number, an email address has a
    # real universal format, so this is validated at the schema layer via
    # pydantic's `EmailStr` (`CarpoolPostCreate`/`Update`) rather than a
    # manual regex. Also the one Divisi actually emails: when a claim/
    # interest is created against this post and this is set, the post
    # owner gets a Resend notification (`app.services.email.send_email`,
    # called from `app/api/routes/carpool.py`'s `create_claim`/
    # `create_interest`) telling them who matched, so they don't have to
    # be watching the app to find out.
    contact_email: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class CarpoolSeatClaimStatus(str, enum.Enum):
    active = "active"
    removed = "removed"


class CarpoolSeatClaim(Base):
    """B27: one rider claiming one seat on a driver's `CarpoolPost`. Its own
    table rather than a repurposed `CarpoolPost` row: claiming a seat
    shouldn't require the claimant to have posted their own "I need a
    ride" first (someone might just want a ride with no notes/origin of
    their own to share), so this links a user directly to a driver's post
    instead. Soft-removed (`status`/`removed_at`) rather than hard-deleted,
    so a released seat leaves a trace the same way a removed
    `ResponsibilitySignup` would. `display_name` is captured at claim time,
    same reasoning as `CarpoolPost.display_name`: a later name change
    shouldn't rewrite history.

    No DB-level uniqueness on (driver_post_id, user_id): a released claim
    stays around as a `removed` row, so a plain unique constraint would
    block re-claiming the same post later. "Already has an active claim on
    this post" is instead checked at the API layer against `status ==
    active` only, same general shape as this codebase's other
    soft-removal checks."""

    __tablename__ = "carpool_seat_claims"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    driver_post_id: Mapped[str] = mapped_column(String, ForeignKey("carpool_posts.id"), index=True, nullable=False)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    display_name: Mapped[str] = mapped_column(String, nullable=False)
    # B34: an opt-in phone/email for the claimant to reach back, mirroring
    # `CarpoolPost.contact_phone`/`.contact_email` but in the other
    # direction: it's the *driver post's owner* who unlocks these once this
    # claim exists, not a matched counterparty. Gated at read time the same
    # way (`app.services.carpool._claim_contact_phone_visible_to`/
    # `_claim_contact_email_visible_to`) to the post's own owner, a group
    # admin, or the claimant themselves; `None` for everyone else, including
    # another claimant on the same post who can already see this row's
    # `display_name` unconditionally.
    contact_phone: Mapped[str | None] = mapped_column(String, nullable=True)
    contact_email: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[CarpoolSeatClaimStatus] = mapped_column(
        SAEnum(CarpoolSeatClaimStatus, native_enum=False),
        nullable=False,
        default=CarpoolSeatClaimStatus.active,
        server_default="active",
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CarpoolRiderInterestStatus(str, enum.Enum):
    active = "active"
    removed = "removed"


class CarpoolRiderInterest(Base):
    """B30: the rider-post mirror of `CarpoolSeatClaim` — one driver
    expressing interest in one rider's `CarpoolPost`. Exists because a
    rider's request has no seats to claim (there's nothing to reserve), yet
    a driver still needs *some* way to signal "I can take you" and unlock
    the rider's `contact_phone` (see that field's docstring on
    `CarpoolPost`). Its own table rather than a repurposed `CarpoolPost`
    row, same reasoning as `CarpoolSeatClaim`: a driver expressing interest
    shouldn't require them to have posted their own "I'm offering a ride"
    first.

    Soft-removed (`status`/`removed_at`) rather than hard-deleted, same
    trace-left-behind reasoning as `CarpoolSeatClaim`. No DB-level
    uniqueness on (rider_post_id, user_id) for the same reason: a released
    interest stays around as a `removed` row, so a plain unique constraint
    would block re-expressing interest later. "Already has an active
    interest on this post" is checked at the API layer against
    `status == active` only, matching `CarpoolSeatClaim`'s own convention.
    `display_name` is captured at interest time, same reasoning as
    `CarpoolSeatClaim.display_name`: a later name change shouldn't rewrite
    history."""

    __tablename__ = "carpool_rider_interests"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    rider_post_id: Mapped[str] = mapped_column(String, ForeignKey("carpool_posts.id"), index=True, nullable=False)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=False)
    display_name: Mapped[str] = mapped_column(String, nullable=False)
    # B34: the rider-interest mirror of `CarpoolSeatClaim.contact_phone`/
    # `.contact_email` just above -- opt-in, revealed to the rider post's
    # own owner (once this interest exists), a group admin, or the
    # interested driver themselves, via `app.services.carpool.
    # _interest_contact_phone_visible_to`/`_interest_contact_email_visible_to`.
    contact_phone: Mapped[str | None] = mapped_column(String, nullable=True)
    contact_email: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[CarpoolRiderInterestStatus] = mapped_column(
        SAEnum(CarpoolRiderInterestStatus, native_enum=False),
        nullable=False,
        default=CarpoolRiderInterestStatus.active,
        server_default="active",
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Team(Base):
    """A group's standing team/committee (e.g. "Publicity Team") a member
    can express interest in helping with, via one or more `TeamRole`s. The
    optional contact's `email`/`phone` are stored independently of whether
    they're shown to members: `contact_show_email`/`contact_show_phone` are
    flat, admin-set booleans, not counterparty-matching like
    `CarpoolPost.contact_phone`'s visibility gate, since a team's contact is
    a shared point of reach, not tied to a specific requester. `sort_order`
    is admin-controlled display order (see `app/api/routes/teams.py`'s
    create route for how it's assigned)."""

    __tablename__ = "teams"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(String, ForeignKey("groups.id"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str] = mapped_column(String, nullable=False, default="")
    contact_name: Mapped[str | None] = mapped_column(String, nullable=True)
    contact_email: Mapped[str | None] = mapped_column(String, nullable=True)
    contact_phone: Mapped[str | None] = mapped_column(String, nullable=True)
    contact_show_email: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    contact_show_phone: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class TeamRoleMode(str, enum.Enum):
    """Per-role, not per-team: a team can freely mix both kinds of roles
    side by side (e.g. "Publicity Team" has a self-signup "Submit to media
    outlets" role alongside a roster-only "Team Lead" role). `interest`
    (the default, every pre-existing role's behavior) is today's
    member-self-signup checklist item. `roster` is a fixed, already-set
    slot (e.g. "President") an admin maintains by hand via named
    `TeamSignup` rows (see that model's own docstring), no self-signup at
    all for that role, gated server-side in `app/api/routes/teams.py`'s
    `create_signup`, not just hidden client-side."""

    interest = "interest"
    roster = "roster"


class TeamRole(Base):
    """One role/task under a `Team` (e.g. "Submit publicity to media
    outlets") a member signs up for. `has_text_field` is a per-role flag,
    not hardcoded to one role name, so any role (e.g. an "Other, tell us
    more" role) can optionally carry a free-text value on its signups.

    `mode` (see `TeamRoleMode`) splits an `interest` role (self-signup,
    today's only behavior) from a `roster` role (admin-maintained, no
    self-signup). `roster_visible_to_members` only matters for a `roster`
    role: `True` shows its `TeamSignup` roster to members read-only,
    `False` skips rendering that role for members entirely (not shown, not
    a placeholder). Irrelevant for an `interest` role, which is always
    visible to members as the interactive checklist item it's always
    been."""

    __tablename__ = "team_roles"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    team_id: Mapped[str] = mapped_column(String, ForeignKey("teams.id"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    has_text_field: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    mode: Mapped[TeamRoleMode] = mapped_column(
        SAEnum(TeamRoleMode, native_enum=False),
        nullable=False,
        default=TeamRoleMode.interest,
        server_default="interest",
    )
    roster_visible_to_members: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class TeamSignup(Base):
    """One row under a `TeamRole`, either a member's own expressed interest
    (on an `interest`-mode role, self-signed-up) or one admin-listed name on
    a fixed roster (on a `roster`-mode role), a legitimate dual use of the
    same table, same conceptual shape `ResponsibilitySignup` already has for
    its own two write-paths (self-signup vs. admin-assigned).

    `user_id`/`guest_name` are mutually exclusive, same precedent as
    `ResponsibilitySignup.guest_name`: an interest-mode self-signup, or a
    roster entry for an actual group member, has `user_id` set and
    `guest_name` null; a roster entry for someone with no Divisi account at
    all (e.g. a board member who never joined the group) has `user_id` null
    and `guest_name` set instead. The `(role_id, user_id)` unique constraint
    only ever fires for the `user_id` case (Postgres treats NULLs as
    distinct), so nothing stops two identical `guest_name`s on the same
    role, the same accepted gap `ResponsibilitySignup`'s own docstring
    already documents for itself.

    `text_value` is only ever set when the role's `has_text_field` is true
    (an `interest`-mode-only concept); toggling that flag off nulls out any
    existing values (see `update_role` in the routes). `contact` is the
    roster mirror: a single free-text field (e.g. an email or phone number)
    an admin can attach to a roster entry, shown alongside its name when the
    role is member-visible. Never set by any self-signup path, only ever
    meaningful on a `roster`-mode role's entries."""

    __tablename__ = "team_signups"
    __table_args__ = (UniqueConstraint("role_id", "user_id", name="uq_team_signup"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    role_id: Mapped[str] = mapped_column(String, ForeignKey("team_roles.id"), index=True, nullable=False)
    user_id: Mapped[str | None] = mapped_column(String, ForeignKey("users.id"), index=True, nullable=True)
    guest_name: Mapped[str | None] = mapped_column(String, nullable=True)
    text_value: Mapped[str | None] = mapped_column(String, nullable=True)
    contact: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
