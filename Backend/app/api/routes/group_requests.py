"""M8: the public "request a group" form. Requests are read and answered
in `/admin` (`app/api/routes/admin.py`)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.api.schemas.admin import GroupRequestCreate
from app.core.rate_limit import rate_limit_group_request
from app.db.models import GroupRequest, GroupRequestStatus
from app.db.session import get_db

router = APIRouter(prefix="/group-requests", tags=["group-requests"])


@router.post("", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(rate_limit_group_request)])
def create_group_request(payload: GroupRequestCreate, db: Session = Depends(get_db)) -> dict[str, str]:
    """No account needed. Never looks at `users`, and always answers the
    same, so it can't tell anyone whether an email has an account. Sending
    the same open request again is accepted but not stored twice."""
    duplicate = (
        db.query(GroupRequest.id)
        .filter(
            GroupRequest.status == GroupRequestStatus.open,
            GroupRequest.email == payload.email,
            GroupRequest.group_name == payload.group_name,
        )
        .first()
    )
    if duplicate is None:
        db.add(GroupRequest(**payload.model_dump()))
        db.commit()
    return {"detail": "Request received"}
