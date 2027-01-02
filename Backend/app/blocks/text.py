"""Text: formatted text and links.

Stored as the small Markdown subset the Frontend renders
(`Frontend/src/lib/blocks/text/richText.ts`): bold, italic, bullets, links.
It is never turned into HTML, so a tag in it is just text.
"""

import re

from pydantic import field_validator

from app.blocks.base import BlockConfig, BlockHandler

TEXT_MAX_LENGTH = 10_000

# Where `[label](target)` points, closed or not. An unclosed one only counts
# when it has a scheme, so "[Solo](see below)" stays plain words.
_LINK_TARGET_RE = re.compile(r"\]\(\s*([^\s)]+)(\))?")
_SAFE_TARGET_RE = re.compile(r"^(?:https?://[^\s/]|mailto:[^\s@]+@)", re.IGNORECASE)


class TextConfig(BlockConfig):
    text: str

    @field_validator("text")
    @classmethod
    def _check(cls, text: str) -> str:
        text = text.strip()
        if not text:
            raise ValueError("Write some text first")
        if len(text) > TEXT_MAX_LENGTH:
            raise ValueError(f"Text can be up to {TEXT_MAX_LENGTH} characters long")
        for target, closed in _LINK_TARGET_RE.findall(text):
            if (closed or ":" in target) and not _SAFE_TARGET_RE.match(target):
                raise ValueError("Links must start with http://, https:// or mailto:")
        return text


BLOCK = BlockHandler(config=TextConfig)
