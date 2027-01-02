"""Sign-up: things people put their own name on, each with an optional limit.
Everyone who can see the page sees the names."""

from collections.abc import Sequence
from typing import Annotated, Any

from pydantic import Field, field_validator

from app.blocks.base import (
    BlockConfig,
    BlockHandler,
    BlockItem,
    Response,
    ResponseRules,
    UniqueIds,
    Viewer,
    people,
    short_text,
    totals,
)

MAX_ITEMS = 50
MAX_LIMIT = 999


class SignupItem(BlockItem):
    text: Annotated[str, short_text(200, "A sign-up item can be up to 200 characters long")]
    # How many people fit. Lowering it below the names already there keeps
    # them: the item just reads as full.
    limit: int | None = Field(default=None, strict=True)

    @field_validator("limit")
    @classmethod
    def _check_limit(cls, limit: int | None) -> int | None:
        if limit is not None and not 1 <= limit <= MAX_LIMIT:
            raise ValueError(f"A limit must be between 1 and {MAX_LIMIT}")
        return limit


class SignupConfig(BlockConfig):
    title: Annotated[str, short_text(120, "A sign-up title can be up to 120 characters long")] = ""
    items: Annotated[list[SignupItem], UniqueIds]

    @field_validator("items")
    @classmethod
    def _check_items(cls, items: list[SignupItem]) -> list[SignupItem]:
        items = [item for item in items if item.text]
        if not items:
            raise ValueError("Add at least one item")
        if len(items) > MAX_ITEMS:
            raise ValueError(f"A sign-up can have up to {MAX_ITEMS} items")
        return items


def _rules(config: SignupConfig) -> ResponseRules:
    return ResponseRules(limits={item.id: item.limit for item in config.items})


def _responses(responses: Sequence[Response], viewer: Viewer) -> dict[str, Any]:
    return {**totals(responses, viewer), "people": people(responses, viewer)}


BLOCK = BlockHandler(config=SignupConfig, rules=_rules, responses=_responses, admin_removes=True)
