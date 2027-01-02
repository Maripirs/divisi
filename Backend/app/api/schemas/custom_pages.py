"""Custom pages and their blocks (M9)."""

from typing import Any

from pydantic import BaseModel

from app.db.models import PageAudience, PageMinIdentity


class PageBlockOut(BaseModel):
    id: str
    type: str
    config: dict[str, Any]
    # What this caller may see of the answers, as the type's handler decided.
    # `None` for a type nobody answers.
    responses: dict[str, Any] | None = None
    response_count: int = 0


class CustomPageOut(BaseModel):
    id: str
    group_id: str
    title: str
    slug: str
    audience: PageAudience
    min_identity: PageMinIdentity
    # In display order, as are the pages themselves.
    blocks: list[PageBlockOut]


class CustomPageCreate(BaseModel):
    title: str


class CustomPageUpdate(BaseModel):
    """Only the fields sent change. The slug never does."""

    title: str | None = None
    audience: PageAudience | None = None
    min_identity: PageMinIdentity | None = None


class CustomPageOrderUpdate(BaseModel):
    """Every custom page id of the group, in the new order."""

    page_ids: list[str]


class PageBlockCreate(BaseModel):
    """`config` is checked against the type's own schema (`app/blocks`)."""

    type: str
    config: dict[str, Any]


class PageBlockUpdate(BaseModel):
    """`remove_responses` is how many answers the admin agreed to lose by
    removing what they answered. With more at stake the save is refused."""

    config: dict[str, Any]
    remove_responses: int = 0


class BlockResponseIn(BaseModel):
    """`value` is checked against the type's own schema, and empty for most."""

    value: dict[str, Any] = {}


class GuestBlockResponseIn(BlockResponseIn):
    """The same identity fields every guest write carries, see
    `ResponsibilitySignupCreate`."""

    local_id: str | None = None
    display_name: str | None = None
    claim_user_id: str | None = None


class BlockOrderUpdate(BaseModel):
    """Every block id of the page, in the new order."""

    block_ids: list[str]
