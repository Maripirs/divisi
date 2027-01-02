"""Clean URL lookups (`/<nickname>` and `/<nickname>/<piece-slug>`), see
`app/api/routes/nicknames.py`. The unauthenticated shapes here carry the
group's display name and whether it has a guest password, nothing else: a
join code or group id only ever comes back after the caller proved guest
access (the right password, or a guest token minted by one) or membership."""

from pydantic import BaseModel, Field


class GroupNicknameUpdate(BaseModel):
    """Admin-only, full replace. `None` or blank clears the nickname."""

    nickname: str | None = None


class NicknamePublicOut(BaseModel):
    group_name: str
    nickname: str
    guest_password_required: bool


class NicknameGuestAuthIn(BaseModel):
    password: str | None = None
    # The second clean URL segment the visitor was headed to, if any: a piece
    # slug comes back resolved as `piece_id` once the password checks out.
    piece_slug: str | None = None


class NicknameGuestResumeIn(BaseModel):
    """Guest tokens this browser already holds (one httpOnly cookie per
    group it unlocked). Any one minted for this nickname's group counts."""

    tokens: list[str] = Field(default_factory=list, max_length=20)
    piece_slug: str | None = None


class NicknameGuestAccessOut(BaseModel):
    """Returned only after a correct password (`token` set) or a valid
    existing guest token (`token` None): the same guest access a join link
    grants. `piece_id` is set when a requested piece slug names a piece
    distributed to this group and not archived. `page_slug` echoes the slug
    when it names a custom page open to guests instead."""

    join_code: str
    token: str | None = None
    piece_id: str | None = None
    page_slug: str | None = None


class NicknameMembershipOut(BaseModel):
    group_id: str


class NicknamePieceOut(BaseModel):
    group_id: str
    piece_id: str
