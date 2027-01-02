"""M8: the site owner's routes behind `/admin`. The gate is on the router,
so a route added here is covered without remembering it, and anyone but a
superadmin gets a plain 404 from all of them."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import require_superadmin
from app.api.schemas.admin import (
    AdminAssignmentOut,
    AdminGroupAdminOut,
    AdminGroupCreate,
    AdminGroupCreatedOut,
    AdminGroupOut,
    GroupAdminAdd,
    GroupDeleteIn,
    GroupRequestOut,
    SetPasswordLinkOut,
)
from app.db.models import Group, GroupMembership, GroupRequest, GroupRequestStatus, GroupRole, User
from app.db.session import get_db
from app.services.common import get_or_404
from app.services.group_admin import (
    AdminAssignment,
    SetPasswordLink,
    assign_group_admin,
    create_group,
    get_admin_membership_or_404,
    issue_set_password_link,
    stop_being_admin,
)
from app.services.group_deletion import delete_group_rows
from app.services.groups import get_group_or_404
from app.services.pieces import reclaim_piece_files

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_superadmin)])


def _link_out(link: SetPasswordLink) -> SetPasswordLinkOut:
    return SetPasswordLinkOut(url=link.url, expires_at=link.expires_at)


def _assignment_out(assignment: AdminAssignment) -> AdminAssignmentOut:
    return AdminAssignmentOut(
        user_id=assignment.user.id,
        name=assignment.user.name,
        email=assignment.user.email,
        outcome=assignment.outcome,
        link=_link_out(assignment.link) if assignment.link else None,
    )


@router.get("/groups", response_model=list[AdminGroupOut])
def list_groups(db: Session = Depends(get_db)) -> list[AdminGroupOut]:
    """Every group, newest first."""
    member_counts = dict(
        db.query(GroupMembership.group_id, func.count()).group_by(GroupMembership.group_id).all()
    )
    admins: dict[str, list[AdminGroupAdminOut]] = {}
    for group_id, user in (
        db.query(GroupMembership.group_id, User)
        .join(User, User.id == GroupMembership.user_id)
        .filter(GroupMembership.role == GroupRole.admin)
        .order_by(GroupMembership.created_at)
    ):
        admins.setdefault(group_id, []).append(
            AdminGroupAdminOut(user_id=user.id, name=user.name, email=user.email, unclaimed=user.unclaimed)
        )
    return [
        AdminGroupOut(
            id=group.id,
            name=group.name,
            nickname=group.nickname,
            member_count=member_counts.get(group.id, 0),
            admins=admins.get(group.id, []),
            created_at=group.created_at,
        )
        for group in db.query(Group).order_by(Group.created_at.desc())
    ]


def _get_open_request(request_id: str, db: Session) -> GroupRequest:
    """Locked, so one request can't be handled twice at once."""
    request = db.query(GroupRequest).filter(GroupRequest.id == request_id).with_for_update().first()
    if request is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Request not found")
    if request.status != GroupRequestStatus.open:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="That request was already handled")
    return request


@router.post("/groups", response_model=AdminGroupCreatedOut, status_code=status.HTTP_201_CREATED)
def create_group_for_admin(payload: AdminGroupCreate, db: Session = Depends(get_db)) -> AdminGroupCreatedOut:
    """Create a group for someone else. The superadmin doesn't join it."""
    if payload.request_id:
        request = _get_open_request(payload.request_id, db)
        request.status = GroupRequestStatus.approved
        request.handled_at = datetime.now(timezone.utc)
    group = create_group(payload.name, None, db)
    assignment = assign_group_admin(group, payload.admin_email, payload.admin_name, db)
    db.commit()
    return AdminGroupCreatedOut(group_id=group.id, group_name=group.name, admin=_assignment_out(assignment))


@router.post("/groups/{group_id}/delete", status_code=status.HTTP_204_NO_CONTENT)
def delete_group(group_id: str, payload: GroupDeleteIn, db: Session = Depends(get_db)) -> None:
    """Permanent. A POST, since the confirmation travels in the body and
    proxies may drop a DELETE's. 400 unless `confirm_group_name` is exact."""
    group = get_group_or_404(group_id, db)
    if payload.confirm_group_name != group.name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Confirmation does not match the group name"
        )
    files = delete_group_rows(group, db)
    db.commit()
    reclaim_piece_files(files, db)


@router.post("/groups/{group_id}/admins", response_model=AdminAssignmentOut)
def add_group_admin(group_id: str, payload: GroupAdminAdd, db: Session = Depends(get_db)) -> AdminAssignmentOut:
    assignment = assign_group_admin(get_group_or_404(group_id, db), payload.email, payload.name, db)
    db.commit()
    return _assignment_out(assignment)


@router.post("/groups/{group_id}/admins/{user_id}/demote", status_code=status.HTTP_204_NO_CONTENT)
def demote_group_admin(group_id: str, user_id: str, db: Session = Depends(get_db)) -> None:
    """They stay in the group as a member."""
    stop_being_admin(get_group_or_404(group_id, db), user_id, leave_group=False, db=db)
    db.commit()


@router.delete("/groups/{group_id}/admins/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_group_admin(group_id: str, user_id: str, db: Session = Depends(get_db)) -> None:
    """They leave the group entirely. Their account is untouched."""
    stop_being_admin(get_group_or_404(group_id, db), user_id, leave_group=True, db=db)
    db.commit()


@router.post("/groups/{group_id}/admins/{user_id}/set-password-link", response_model=SetPasswordLinkOut)
def reissue_set_password_link(group_id: str, user_id: str, db: Session = Depends(get_db)) -> SetPasswordLinkOut:
    """For a link that expired or got lost: the earlier one stops working.
    409 once the account has been claimed."""
    get_admin_membership_or_404(group_id, user_id, db)
    user = get_or_404(db, User, user_id, "User not found")
    link = issue_set_password_link(user, group_id, db)
    db.commit()
    return _link_out(link)


@router.get("/requests", response_model=list[GroupRequestOut])
def list_open_requests(db: Session = Depends(get_db)) -> list[GroupRequest]:
    """Oldest first: whoever has waited longest."""
    return (
        db.query(GroupRequest)
        .filter(GroupRequest.status == GroupRequestStatus.open)
        .order_by(GroupRequest.created_at)
        .all()
    )


@router.post("/requests/{request_id}/dismiss", status_code=status.HTTP_204_NO_CONTENT)
def dismiss_request(request_id: str, db: Session = Depends(get_db)) -> None:
    request = _get_open_request(request_id, db)
    request.status = GroupRequestStatus.dismissed
    request.handled_at = datetime.now(timezone.utc)
    db.commit()
