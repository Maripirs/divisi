"""M8: shapes for the superadmin routes and the public group request form.
No shape here accepts or returns `is_superadmin`."""

from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, Field, StringConstraints

from app.core.emails import NormalizedEmail
from app.services.group_admin import AdminOutcome


def _blank_to_none(value: object) -> object:
    return None if isinstance(value, str) and not value.strip() else value


ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
OptionalShortText = Annotated[ShortText | None, BeforeValidator(_blank_to_none)]
NoteText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]
OptionalNoteText = Annotated[NoteText | None, BeforeValidator(_blank_to_none)]


class GroupRequestCreate(BaseModel):
    group_name: ShortText
    requester_name: ShortText
    email: NormalizedEmail
    note: OptionalNoteText = None


class GroupRequestOut(BaseModel):
    id: str
    group_name: str
    requester_name: str
    email: str
    note: str | None
    created_at: datetime

    model_config = {"from_attributes": True}


class AdminGroupAdminOut(BaseModel):
    user_id: str
    name: str
    email: str
    # No password set and no Google sign-in yet: a new link can be issued.
    unclaimed: bool


class AdminGroupOut(BaseModel):
    id: str
    name: str
    nickname: str | None
    member_count: int
    admins: list[AdminGroupAdminOut]
    created_at: datetime


class AdminGroupCreate(BaseModel):
    name: ShortText
    admin_email: NormalizedEmail
    admin_name: ShortText
    # The open request this fulfils, marked approved in the same transaction.
    request_id: str | None = None


class GroupAdminAdd(BaseModel):
    email: NormalizedEmail
    # Only used, and then required, when the email has no account yet.
    name: OptionalShortText = None


class GroupDeleteIn(BaseModel):
    confirm_group_name: str = Field(description="Must match the group's name exactly")


class SetPasswordLinkOut(BaseModel):
    """Shown once: only the token's hash is stored, so it can't be read back."""

    url: str
    expires_at: datetime


class AdminAssignmentOut(BaseModel):
    user_id: str
    name: str
    email: str
    outcome: AdminOutcome
    # Only ever set when `outcome` is `created`.
    link: SetPasswordLinkOut | None


class AdminGroupCreatedOut(BaseModel):
    group_id: str
    group_name: str
    admin: AdminAssignmentOut
