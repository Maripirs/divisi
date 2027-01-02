"""Clean URL lookups: a group's nickname (`/sfcc`) and its pieces' slugs
(`/sfcc/der-abend`), resolved for the Frontend's `reroute` hook and its
`/[nickname]` gate pages.

Its own `/nicknames` prefix rather than living under `/groups` or `/guest`,
whose `/{group_id}/...` and `/{join_code}/...` routes would otherwise
shadow (or be shadowed by) a nickname that happens to spell one of their
sub-paths, like a group nicknamed "members".

SECURITY, the main risk of this whole feature: a nickname is guessable in a
way a join code or group id is not (it's chosen to be memorable), and
`/guest/groups/{id}/info` turns any group id into its join code, which is
the guest credential on its own. So nothing in this router reachable
without a member session returns a group id, a join code, or member data,
except right after the caller proved guest access:

- `GET /{nickname}/public`: name + "has a guest password" only.
- `POST /{nickname}/guest-auth`: the group's guest password, checked with
  the same bcrypt helper and per-IP guest rate limit as
  `POST /guest/{join_code}/auth`. A group with no guest password has
  nothing to check, so this always refuses for it: there, the nickname is
  a signpost ("ask your director for the join link"), never a way in.
- `POST /{nickname}/guest-resume`: a guest token this browser already got
  from a correct password (for this same group) stands in for retyping it.
  Same no-password refusal.

The member routes require a real session and answer 404 (never 403, never
an id) to a non-member, so they can't be used to map a nickname to an id
either.
"""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.api.schemas import (
    NicknameGuestAccessOut,
    NicknameGuestAuthIn,
    NicknameGuestResumeIn,
    NicknameMembershipOut,
    NicknamePieceOut,
    NicknamePublicOut,
)
from app.core.rate_limit import rate_limit_guest, rate_limit_guest_password
from app.core.security import create_guest_token, decode_guest_token, verify_password
from app.db.models import CustomPage, Distribution, Group, OwnerType, PageAudience, Piece, PieceVersion, User
from app.db.session import get_db
from app.services.clean_urls import GROUP_TAB_SEGMENTS, normalize_nickname
from app.services.groups import group_role
from app.services.pieces import require_piece_access

router = APIRouter(prefix="/nicknames", tags=["nicknames"])

_NOT_FOUND = "Group not found"
_NO_GUEST_ACCESS = "This group has no guest password. Ask your director for the join link."


def _group_by_nickname_or_404(nickname: str, db: Session) -> Group:
    value = normalize_nickname(nickname)
    group = db.query(Group).filter(Group.nickname == value).first() if value else None
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_NOT_FOUND)
    return group


def _require_guest_password_group(group: Group) -> str:
    """The group's password hash, or a 403 for a group without one (see
    the module docstring for why that never grants access here)."""
    if group.guest_password_hash is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=_NO_GUEST_ACCESS)
    return group.guest_password_hash


def _guest_piece_id(group: Group, piece_slug: str | None, db: Session) -> str | None:
    """The piece a guest of `group` may open at `/<nickname>/<piece_slug>`:
    one of this group's pieces with a version distributed to it and not
    archived, the same set the join-code guest routes serve. `None` for no
    slug, a tab segment, or anything outside that set."""
    if not piece_slug or piece_slug in GROUP_TAB_SEGMENTS:
        return None
    row = (
        db.query(Piece.id)
        .join(PieceVersion, PieceVersion.piece_id == Piece.id)
        .join(Distribution, Distribution.piece_version_id == PieceVersion.id)
        .filter(
            Piece.owner_type == OwnerType.group,
            Piece.owner_id == group.id,
            Piece.slug == piece_slug.lower(),
            Piece.archived_at.is_(None),
            Distribution.group_id == group.id,
        )
        .first()
    )
    return row[0] if row else None


def _page_by_slug(group: Group, slug: str | None, db: Session) -> CustomPage | None:
    if not slug:
        return None
    return db.query(CustomPage).filter(CustomPage.group_id == group.id, CustomPage.slug == slug.lower()).first()


def _guest_page_slug(group: Group, slug: str | None, db: Session) -> str | None:
    """The custom page a guest of `group` may open at `/<nickname>/<slug>`."""
    page = _page_by_slug(group, slug, db)
    return page.slug if page and page.audience == PageAudience.everyone else None


@router.get("/{nickname}/public", response_model=NicknamePublicOut, dependencies=[Depends(rate_limit_guest)])
def get_nickname_public(nickname: str, db: Session = Depends(get_db)) -> NicknamePublicOut:
    """What a logged-out visitor's `/<nickname>` page may show before any
    proof: the group's name and whether it has a guest password (which
    decides between a password prompt and "ask your director"). 404 for an
    unknown nickname."""
    group = _group_by_nickname_or_404(nickname, db)
    return NicknamePublicOut(
        group_name=group.name,
        nickname=group.nickname,
        guest_password_required=group.guest_password_hash is not None,
    )


@router.post(
    "/{nickname}/guest-auth",
    response_model=NicknameGuestAccessOut,
    dependencies=[Depends(rate_limit_guest), Depends(rate_limit_guest_password)],
)
def nickname_guest_auth(
    nickname: str, payload: NicknameGuestAuthIn, db: Session = Depends(get_db)
) -> NicknameGuestAccessOut:
    """The clean URL counterpart to `POST /guest/{join_code}/auth`: right
    password -> a guest token plus the join code (exactly what the join
    link would have handed over), wrong or missing -> 401. A group with no
    guest password -> 403, always."""
    group = _group_by_nickname_or_404(nickname, db)
    password_hash = _require_guest_password_group(group)
    if payload.password is None or not verify_password(payload.password, password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Incorrect or missing group password")
    return NicknameGuestAccessOut(
        join_code=group.join_code,
        token=create_guest_token(group.id),
        piece_id=_guest_piece_id(group, payload.piece_slug, db),
        page_slug=_guest_page_slug(group, payload.piece_slug, db),
    )


@router.post(
    "/{nickname}/guest-resume", response_model=NicknameGuestAccessOut, dependencies=[Depends(rate_limit_guest)]
)
def nickname_guest_resume(
    nickname: str, payload: NicknameGuestResumeIn, db: Session = Depends(get_db)
) -> NicknameGuestAccessOut:
    """A returning guest: the Frontend forwards every guest-token cookie the
    browser holds (they're keyed by join code, which it doesn't know yet),
    and any one that is a valid, unexpired guest token for this group
    counts as having typed the password. 401 otherwise; 403 for a group
    with no guest password, same as `guest-auth`."""
    group = _group_by_nickname_or_404(nickname, db)
    _require_guest_password_group(group)
    if not any(decode_guest_token(token) == group.id for token in payload.tokens):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="No guest session for this group")
    return NicknameGuestAccessOut(
        join_code=group.join_code,
        piece_id=_guest_piece_id(group, payload.piece_slug, db),
        page_slug=_guest_page_slug(group, payload.piece_slug, db),
    )


@router.get("/{nickname}/membership", response_model=NicknameMembershipOut)
def get_nickname_membership(
    nickname: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> NicknameMembershipOut:
    """The group id behind a nickname, for a member or admin of it only.
    Not a member reads exactly like an unknown nickname (404)."""
    group = _group_by_nickname_or_404(nickname, db)
    if group_role(group.id, current_user.id, db) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_NOT_FOUND)
    return NicknameMembershipOut(group_id=group.id)


@router.get("/{nickname}/pieces/{slug}", response_model=NicknamePieceOut)
def get_nickname_piece(
    nickname: str,
    slug: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> NicknamePieceOut:
    """`/<nickname>/<slug>` for a signed-in caller: the piece id, under the
    same rules as opening `/piece/<id>` (`require_piece_access`: a member
    or admin of the owning group, archived pieces for admins only). Every
    refusal is a plain 404, so a non-member learns nothing, not even
    whether the slug exists."""
    group = _group_by_nickname_or_404(nickname, db)
    piece = (
        db.query(Piece)
        .filter(Piece.owner_type == OwnerType.group, Piece.owner_id == group.id, Piece.slug == slug.lower())
        .first()
    )
    if piece is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Piece not found")
    try:
        require_piece_access(piece, current_user.id, db)
    except HTTPException as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Piece not found") from exc
    return NicknamePieceOut(group_id=group.id, piece_id=piece.id)


@router.get("/{nickname}/pages/{slug}", response_model=NicknameMembershipOut)
def get_nickname_page(
    nickname: str,
    slug: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> NicknameMembershipOut:
    """`/<nickname>/<slug>` for a custom page: the group to open it in. The
    same plain 404 for a non-member and for no such page."""
    group = _group_by_nickname_or_404(nickname, db)
    if group_role(group.id, current_user.id, db) is None or _page_by_slug(group, slug, db) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found")
    return NicknameMembershipOut(group_id=group.id)
