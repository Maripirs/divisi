"""Every block type, by the name stored in `page_blocks.type`. Never rename a
key: stored blocks would stop showing."""

from app.blocks import checklist, poll, signup, text
from app.blocks.base import BlockHandler

BLOCK_TYPES: dict[str, BlockHandler] = {
    "text": text.BLOCK,
    "checklist": checklist.BLOCK,
    "signup": signup.BLOCK,
    "poll": poll.BLOCK,
}
