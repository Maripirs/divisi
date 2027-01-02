"""Group, group-page-settings, and membership shapes."""

from pydantic import BaseModel

from app.core.emails import NormalizedEmail
from app.db.models import GroupPage, GroupRole, PageAudience, PageMinIdentity


class GroupCreate(BaseModel):
    name: str
    # Optional second factor on the guest (no-login) join-code view — see
    # `Group.guest_password_hash`. `None`/omitted means no password.
    guest_password: str | None = None


class GroupJoinIn(BaseModel):
    """Self-join by join code (`POST /groups/join`): the same code a guest
    link carries. Matched case-insensitively."""

    join_code: str


class GroupOut(BaseModel):
    id: str
    name: str
    join_code: str  # B6: share this (or a link embedding it) to let guests in
    role: GroupRole  # the requesting user's role in this group
    has_guest_password: bool  # never the password/hash itself, just whether one is set
    description: str | None = None  # free-text blurb on the group's Info/About page
    # A regular weekly rehearsal slot, e.g. weekday=2 ("Wednesday"),
    # time="19:00" — see `Group.rehearsal_weekday`'s doc comment for why no
    # timezone is stored. Both `None` means unset.
    rehearsal_weekday: int | None = None
    rehearsal_time: str | None = None
    # Optional clean URL handle (`/sfcc`), already lowercase. `None` = unset.
    nickname: str | None = None

    model_config = {"from_attributes": True}


class GroupDescriptionUpdate(BaseModel):
    """Admin-only, full replace — `None`/omitted clears it back to nothing
    written yet."""

    description: str | None = None


class GroupRehearsalScheduleUpdate(BaseModel):
    """Admin-only, full replace — both fields always set or cleared
    together (a weekday with no time, or vice versa, isn't a valid
    schedule), enforced in the route rather than here to keep this a plain
    passthrough shape like the sibling `*Update` models."""

    rehearsal_weekday: int | None = None
    rehearsal_time: str | None = None


class GroupGuestSettingsUpdate(BaseModel):
    """Partial patch: a field left out of the request body is left
    untouched (checked via Pydantic's `model_fields_set`, not just "was it
    `None`") — currently just the password, since B12 moved per-page guest
    visibility (formerly `guest_homework_visible`) to
    `GET/PUT /groups/{id}/page-settings` below. Explicitly sending
    `guest_password: null` does clear it — that's a provided value, just an
    empty one."""

    guest_password: str | None = None


class GroupPageSettingOut(BaseModel):
    page: GroupPage
    enabled: bool
    audience: PageAudience
    # B19: credential-state floor for writes on this page. Always present;
    # `anyone` for every group that predates B19.
    min_identity: PageMinIdentity

    model_config = {"from_attributes": True}


class GroupPageSettingUpdate(BaseModel):
    """Only the fields sent are applied, so turning a page on or off keeps
    its stored audience, and changing an audience can't turn a page off."""

    page: GroupPage
    enabled: bool | None = None
    audience: PageAudience | None = None
    min_identity: PageMinIdentity | None = None


class CustomPageAudienceUpdate(BaseModel):
    id: str
    audience: PageAudience


class GroupPageSettingsUpdate(BaseModel):
    """Partial: only the pages included get changed — a group always has
    a row per page already (seeded/backfilled), so this is an update, not a
    replace-everything-or-nothing operation."""

    pages: list[GroupPageSettingUpdate]
    # Saved with the built-in ones, so the admin's one Save is all or nothing.
    custom_pages: list[CustomPageAudienceUpdate] = []


class GroupMemberAdd(BaseModel):
    email: NormalizedEmail
    role: GroupRole = GroupRole.member


class GroupMemberRoleUpdate(BaseModel):
    role: GroupRole


class GroupMemberTitleUpdate(BaseModel):
    """Admin-only, full replace — `None`/omitted clears it. E.g. "Soprano 2
    — Section leader", shown next to the member on the group's Members
    page."""

    title: str | None = None


class GroupMemberMergeIn(BaseModel):
    """Admin-only: the real member an unverified (anonymous) participant
    is folded into by `POST /groups/{id}/members/{user_id}/merge`."""

    target_user_id: str


class KnownNameOut(BaseModel):
    """One distinct free-text guest name from `app.services.known_names.
    list_known_names`, with how many signup/post/claim/interest rows across
    the group carry it. `phone`/`email` are the most-recently-created
    non-null value seen for that name across the Carpool tables that carry
    contact info (independently picked for each), `None` when the name
    never came with that piece of contact info (e.g. Responsibilities-only
    names always have both `None`, since that table has no contact
    fields). This route is admin-only, so no extra visibility gating is
    applied here beyond that."""

    name: str
    count: int
    phone: str | None = None
    email: str | None = None


class KnownNameRenameIn(BaseModel):
    old_name: str
    new_name: str


class GroupMemberOut(BaseModel):
    user_id: str
    # Plain `str`, not `EmailStr`: an anonymous participant (B19) carries a
    # synthetic `anon-<uuid>@participants.divisi.invalid` address that is
    # deliberately non-routable and fails RFC-6761 email validation.
    email: str
    name: str
    role: GroupRole
    title: str | None = None
    # B19 roster badge: True for an anonymous participant (a local-only
    # singer who acted before registering), so a conductor can tell them
    # apart from a real account at a glance.
    is_anonymous: bool = False

    model_config = {"from_attributes": True}


class SeasonResetIn(BaseModel):
    """The "Start new season" request (`POST /groups/{id}/season-reset`). Every category
    defaults off, so an omitted field never deletes anything. The Frontend
    pre-checks everything but `archive_pieces`. `confirm_group_name` must
    equal the group's name exactly, a server-side guard against a stray or
    scripted call wiping the wrong group."""

    confirm_group_name: str
    homework: bool = False
    carpool: bool = False
    weekly_notes: bool = False
    responsibilities: bool = False
    team_signups: bool = False
    archive_pieces: bool = False


class SeasonResetCarpoolCounts(BaseModel):
    events: int
    posts: int
    seat_claims: int
    rider_interests: int


class SeasonResetResponsibilityCounts(BaseModel):
    dates: int
    signups: int


class SeasonResetOut(BaseModel):
    """Rows deleted (or pieces archived) per category; `None` for a
    category that wasn't selected."""

    homework: int | None = None
    carpool: SeasonResetCarpoolCounts | None = None
    weekly_notes: int | None = None
    responsibilities: SeasonResetResponsibilityCounts | None = None
    team_signups: int | None = None
    archived_pieces: int | None = None
