"""What every block type is made of."""

from __future__ import annotations

from dataclasses import dataclass

from pydantic import AfterValidator, BaseModel, ConfigDict, Field


class BlockConfig(BaseModel):
    """Base for a block's config schema. Unknown fields are refused, so
    nothing lands in the database that no schema describes. Raise
    `ValueError` with a sentence an admin can act on: it is shown as is."""

    model_config = ConfigDict(extra="forbid")


class BlockItem(BaseModel):
    """One entry in a block's list (a checklist item, later an option). The
    client makes up `id` once, when the entry is added, and keeps it through
    every edit: ticks are stored against it."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[A-Za-z0-9-]{1,64}$")


def _ids_are_unique(items: list) -> list:
    if len({item.id for item in items}) != len(items):
        raise ValueError("Two items have the same id")
    return items


# For a config's `list[SomeBlockItem]` field.
UniqueIds = AfterValidator(_ids_are_unique)


@dataclass(frozen=True)
class BlockHandler:
    """A block type, as the generic routes see it."""

    config: type[BlockConfig]
