"""Checklist: an optional title and things to tick off. The ticks never get
here, they stay in each person's browser."""

from typing import Annotated

from pydantic import field_validator

from app.blocks.base import BlockConfig, BlockHandler, BlockItem, UniqueIds

MAX_ITEMS = 100
ITEM_MAX_LENGTH = 300
TITLE_MAX_LENGTH = 120


class ChecklistItem(BlockItem):
    text: str

    @field_validator("text")
    @classmethod
    def _check(cls, text: str) -> str:
        text = text.strip()
        if len(text) > ITEM_MAX_LENGTH:
            raise ValueError(f"A checklist item can be up to {ITEM_MAX_LENGTH} characters long")
        return text


class ChecklistConfig(BlockConfig):
    title: str = ""
    items: Annotated[list[ChecklistItem], UniqueIds]

    @field_validator("title")
    @classmethod
    def _check_title(cls, title: str) -> str:
        title = title.strip()
        if len(title) > TITLE_MAX_LENGTH:
            raise ValueError(f"A checklist title can be up to {TITLE_MAX_LENGTH} characters long")
        return title

    @field_validator("items")
    @classmethod
    def _check_items(cls, items: list[ChecklistItem]) -> list[ChecklistItem]:
        # A row left blank in the editor is not an item.
        items = [item for item in items if item.text]
        if not items:
            raise ValueError("Add at least one item")
        if len(items) > MAX_ITEMS:
            raise ValueError(f"A checklist can have up to {MAX_ITEMS} items")
        return items


BLOCK = BlockHandler(config=ChecklistConfig)
