"""M8: the superadmin's side of a group: creating one, naming its admins by
email, and handing a brand-new account to its owner.

Accounts are handed over with a single-use set-password link, never a
password. The one rule everything here protects: an email that already has
an account is only ever added to the group. It never gets a link and its
password is never touched, otherwise `/admin` would be a way to take over
anyone's account.

Nothing here commits; the routes own the transaction.
"""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from enum import Enum
from urllib.parse import quote

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.emails import normalize_email
from app.core.join_codes import generate_join_code
from app.core.security import generate_reset_token, hash_password
from app.db.models import Group, GroupMembership, GroupRole, PasswordResetToken, User
from app.services.groups import remaining_admins_excluding
from app.services.pages import seed_default_page_settings

SET_PASSWORD_LINK_TTL = timedelta(days=7)

_JOIN_CODE_CREATE_ATTEMPTS = 5


class AdminOutcome(str, Enum):
    """What naming a group admin by email did."""

    created = "created"  # no account had that email: a new one, with a link
    added = "added"  # existing account, new to this group
    promoted = "promoted"  # existing member, now an admin
    unchanged = "unchanged"  # already an admin of this group


@dataclass(frozen=True)
class SetPasswordLink:
    """The only place the raw link exists. Returned to the superadmin once,
    never stored or logged."""

    url: str
    expires_at: datetime


@dataclass(frozen=True)
class AdminAssignment:
    user: User
    outcome: AdminOutcome
    link: SetPasswordLink | None


def create_group(name: str, guest_password: str | None, db: Session) -> Group:
    """A new group with its default pages and no members yet."""
    guest_password_hash = hash_password(guest_password) if guest_password else None
    for attempt in range(_JOIN_CODE_CREATE_ATTEMPTS):
        group = Group(name=name, join_code=generate_join_code(), guest_password_hash=guest_password_hash)
        try:
            # A join code collision (astronomically unlikely) only undoes
            # this savepoint, not what the caller already did.
            with db.begin_nested():
                db.add(group)
            break
        except IntegrityError:
            if attempt == _JOIN_CODE_CREATE_ATTEMPTS - 1:
                raise
    seed_default_page_settings(group.id, db)
    return group


def create_group_with_admin(
    *, name: str, admin_user_id: str, guest_password: str | None, db: Session
) -> Group:
    group = create_group(name, guest_password, db)
    db.add(GroupMembership(group_id=group.id, user_id=admin_user_id, role=GroupRole.admin))
    return group


def _create_unclaimed_user(email: str, name: str, db: Session) -> User | None:
    """`None` when someone registered that email in the meantime."""
    user = User(
        email=email,
        name=name,
        # Unknowable, same as an OAuth-only account (`oauth_callback`).
        hashed_password=hash_password(secrets.token_urlsafe(32)),
        unclaimed=True,
    )
    try:
        with db.begin_nested():
            db.add(user)
    except IntegrityError:
        return None
    return user


def issue_set_password_link(user: User, group_id: str, db: Session) -> SetPasswordLink:
    """A fresh 7-day link, replacing any earlier one. 409 once the account
    has been claimed."""
    # Locked so a claim happening right now can't slip in between the check
    # and the new token.
    db.refresh(user, with_for_update=True)
    if not user.unclaimed:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="That person has already set up their account",
        )
    db.query(PasswordResetToken).filter(
        PasswordResetToken.user_id == user.id, PasswordResetToken.used_at.is_(None)
    ).delete(synchronize_session=False)
    raw_token, token_hash = generate_reset_token()
    expires_at = datetime.now(timezone.utc) + SET_PASSWORD_LINK_TTL
    db.add(PasswordResetToken(user_id=user.id, token_hash=token_hash, expires_at=expires_at))
    # `first=1` only picks the page's wording ("Set your password").
    url = (
        f"{get_settings().frontend_base_url}/reset-password?token={raw_token}&first=1"
        f"&redirectTo={quote(f'/groups/{group_id}', safe='')}"
    )
    return SetPasswordLink(url=url, expires_at=expires_at)


def assign_group_admin(group: Group, email: str, name: str | None, db: Session) -> AdminAssignment:
    """Make the account behind `email` an admin of `group`, creating the
    account (and its link) only when there is none."""
    email = normalize_email(email)
    user = db.query(User).filter(User.email == email).first()
    created = False
    if user is None:
        if not name:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No account has that email yet. Add their name to create one",
            )
        user = _create_unclaimed_user(email, name, db)
        created = user is not None
        if user is None:
            user = db.query(User).filter(User.email == email).one()
    if user.is_anonymous:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="That is a guest, not an account")

    membership = _membership(group.id, user.id, db)
    if membership is None:
        db.add(GroupMembership(group_id=group.id, user_id=user.id, role=GroupRole.admin))
        outcome = AdminOutcome.created if created else AdminOutcome.added
    elif membership.role == GroupRole.admin:
        outcome = AdminOutcome.unchanged
    else:
        membership.role = GroupRole.admin
        membership.is_guest = False
        outcome = AdminOutcome.promoted
    db.flush()
    link = issue_set_password_link(user, group.id, db) if created else None
    return AdminAssignment(user=user, outcome=outcome, link=link)


def _membership(group_id: str, user_id: str, db: Session) -> GroupMembership | None:
    return (
        db.query(GroupMembership)
        .filter(GroupMembership.group_id == group_id, GroupMembership.user_id == user_id)
        .first()
    )


def get_admin_membership_or_404(group_id: str, user_id: str, db: Session) -> GroupMembership:
    membership = _membership(group_id, user_id, db)
    if membership is None or membership.role != GroupRole.admin:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not an admin of this group")
    return membership


def stop_being_admin(group: Group, user_id: str, *, leave_group: bool, db: Session) -> None:
    """Demote an admin to member, or take them out of the group. 409 for
    the last admin either way."""
    # Two admins removed at once must not each see the other as the one left.
    db.refresh(group, with_for_update=True)
    membership = get_admin_membership_or_404(group.id, user_id, db)
    if remaining_admins_excluding(group.id, user_id, db) == 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="A group needs at least one admin. Add another one first"
        )
    if leave_group:
        db.delete(membership)
    else:
        membership.role = GroupRole.member
