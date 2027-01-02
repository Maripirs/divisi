"""What every block type is made of."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from pydantic import AfterValidator, BaseModel, ConfigDict, Field


class BlockConfig(BaseModel):
    """Base for a block's config schema. Unknown fields are refused, so
    nothing lands in the database that no schema describes. Raise
    `ValueError` with a sentence an admin can act on: it is shown as is."""

    model_config = ConfigDict(extra="forbid")


class BlockItem(BaseModel):
    """One entry in a block's list (a checklist item, a poll option). The
    client makes up `id` once, when the entry is added, and keeps it through
    every edit: ticks and responses are stored against it."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[A-Za-z0-9-]{1,64}$")


def _ids_are_unique(items: list) -> list:
    if len({item.id for item in items}) != len(items):
        raise ValueError("Two items have the same id")
    return items


# For a config's `list[SomeBlockItem]` field.
UniqueIds = AfterValidator(_ids_are_unique)


def short_text(max_length: int, too_long: str, missing: str | None = None) -> AfterValidator:
    """For a config's one-line `str` field: trimmed, at most `max_length`
    (`too_long` says so), and refused when empty if `missing` is given."""

    def check(text: str) -> str:
        text = text.strip()
        if missing and not text:
            raise ValueError(missing)
        if len(text) > max_length:
            raise ValueError(too_long)
        return text

    return AfterValidator(check)


class NoValue(BlockConfig):
    """An answer that is complete just by naming the item."""


@dataclass(frozen=True)
class ResponseRules:
    """What one block's config accepts right now."""

    # The items that take responses, each with how many people fit (`None`
    # for no limit).
    limits: Mapping[str, int | None]
    # One item per person: answering another one moves their answer.
    single: bool = False


@dataclass(frozen=True)
class Viewer:
    """Who is looking. `user_id` is `None` for a guest who hasn't done
    anything yet."""

    user_id: str | None
    is_admin: bool


@dataclass(frozen=True)
class Response:
    id: str
    item_id: str
    user_id: str
    name: str
    value: dict[str, Any]


def totals(responses: Sequence[Response], viewer: Viewer) -> dict[str, Any]:
    """How many per item, plus the viewer's own. Says nothing about who the
    others are."""
    return {
        "counts": dict(Counter(r.item_id for r in responses)),
        "mine": {r.item_id: r.value for r in responses if r.user_id == viewer.user_id},
    }


def people(responses: Sequence[Response], viewer: Viewer) -> dict[str, list[dict[str, str]]]:
    """The names per item, oldest first, with the response id an admin needs
    to remove one. Never an email or a user id."""
    out: dict[str, list[dict[str, str]]] = {}
    for r in responses:
        entry = {"name": r.name, "id": r.id} if viewer.is_admin else {"name": r.name}
        out.setdefault(r.item_id, []).append(entry)
    return out


@dataclass(frozen=True)
class BlockHandler:
    """A block type, as the generic routes see it."""

    config: type[BlockConfig]
    # `None`: nobody answers this type.
    rules: Callable[[Any], ResponseRules] | None = None
    value: type[BlockConfig] = NoValue
    # What a viewer gets to see of the answers. Anything that names people
    # has to be asked for here.
    responses: Callable[[Sequence[Response], Viewer], dict[str, Any]] = totals
    # Whether an admin may remove someone else's answer.
    admin_removes: bool = False
