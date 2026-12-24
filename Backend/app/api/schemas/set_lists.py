"""Set lists: a group's named, ordered lists of pieces for rehearsal and
performance. See `app.db.models.SetList`."""

from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints

SetListName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
PieceIds = Annotated[list[str], Field(max_length=200)]


class SetListCreate(BaseModel):
    name: SetListName
    piece_ids: PieceIds = []


class SetListUpdate(BaseModel):
    """Partial: rename, or replace the whole running order, or both.
    `piece_ids` is always the complete new order (reordering, adding and
    removing are all just a new list)."""

    name: SetListName | None = None
    piece_ids: PieceIds | None = None


class SetListItemOut(BaseModel):
    id: str
    piece_id: str
    title: str
    composer: str | None
    # The version members see (the newest one distributed to the group).
    # Null, with both flags false, for a piece only its admins can see yet.
    version_id: str | None
    has_music: bool
    has_pdf: bool
    archived: bool


class SetListOut(BaseModel):
    id: str
    group_id: str
    name: str
    created_at: datetime
    items: list[SetListItemOut]
