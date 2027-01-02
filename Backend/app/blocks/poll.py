"""Poll: one question, one or several picks each. Everyone sees the totals,
only the group's admins see who picked what."""

from collections.abc import Sequence
from typing import Annotated, Any

from pydantic import field_validator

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

MAX_OPTIONS = 20


class PollOption(BlockItem):
    text: Annotated[str, short_text(200, "A poll option can be up to 200 characters long")]


class PollConfig(BlockConfig):
    question: Annotated[str, short_text(200, "A question can be up to 200 characters long", "Write a question first")]
    multiple: bool = False
    options: Annotated[list[PollOption], UniqueIds]

    @field_validator("options")
    @classmethod
    def _check_options(cls, options: list[PollOption]) -> list[PollOption]:
        options = [option for option in options if option.text]
        if len(options) < 2:
            raise ValueError("Add at least two options")
        if len(options) > MAX_OPTIONS:
            raise ValueError(f"A poll can have up to {MAX_OPTIONS} options")
        return options


def _rules(config: PollConfig) -> ResponseRules:
    return ResponseRules(limits={option.id: None for option in config.options}, single=not config.multiple)


def _responses(responses: Sequence[Response], viewer: Viewer) -> dict[str, Any]:
    out = totals(responses, viewer)
    if viewer.is_admin:
        out["people"] = people(responses, viewer)
    return out


BLOCK = BlockHandler(config=PollConfig, rules=_rules, responses=_responses)
