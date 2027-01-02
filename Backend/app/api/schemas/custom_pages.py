"""Custom pages and their blocks (M9)."""

from typing import Any

from pydantic import BaseModel

from app.db.models import PageAudience, PageMinIdentity


class PageBlockOut(BaseModel):
    id: str
    type: str
    config: dict[str, Any]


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


class PageBlockCreate(BaseModel):
    """`config` is checked against the type's own schema (`app/blocks`)."""

    type: str
    config: dict[str, Any]


class PageBlockUpdate(BaseModel):
    config: dict[str, Any]


class BlockOrderUpdate(BaseModel):
    """Every block id of the page, in the new order."""

    block_ids: list[str]
