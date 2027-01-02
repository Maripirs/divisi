"""Custom pages and their blocks. Nothing here or in the routes knows one
block type from another: what differs lives in `app/blocks`.

Every change to a page's blocks first locks the page row, and adding or
reordering pages locks the group's, so two admins working at once can't end up with the same
position or squeeze past a limit.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.schemas.custom_pages import CustomPageOut, PageBlockOut
from app.blocks.base import Viewer
from app.blocks.registry import BLOCK_TYPES
from app.db.models import CustomPage, Group, PageAudience, PageBlock
from app.services.block_responses import (
    blocks_out,
    delete_block_responses,
    invalid,
    lock_block_or_404,
    lock_blocks,
    reconfigure,
    validated,
)
from app.services.clean_urls import unique_page_slug

MAX_PAGES_PER_GROUP = 20
MAX_BLOCKS_PER_PAGE = 30
PAGE_TITLE_MAX_LENGTH = 60


def _clean_title(raw: str) -> str:
    title = " ".join(raw.split())
    if not title:
        raise invalid("Give the page a title")
    if len(title) > PAGE_TITLE_MAX_LENGTH:
        raise invalid(f"A page title can be up to {PAGE_TITLE_MAX_LENGTH} characters long")
    return title


def _clean_config(block_type: str, config: dict[str, Any]) -> dict[str, Any]:
    handler = BLOCK_TYPES.get(block_type)
    if handler is None:
        raise invalid("Unknown block type")
    return validated(handler.config, config)


def page_out(page: CustomPage, blocks: list[PageBlockOut]) -> CustomPageOut:
    return CustomPageOut(
        id=page.id,
        group_id=page.group_id,
        title=page.title,
        slug=page.slug,
        audience=page.audience,
        min_identity=page.min_identity,
        blocks=blocks,
    )


def custom_pages_out(group_id: str, viewer: Viewer, db: Session, guest: bool = False) -> list[CustomPageOut]:
    """The group's pages with their blocks, in order. With `guest`, only the
    ones open to everyone."""
    query = db.query(CustomPage).filter(CustomPage.group_id == group_id)
    if guest:
        query = query.filter(CustomPage.audience == PageAudience.everyone)
    pages = query.order_by(CustomPage.position, CustomPage.id).all()
    blocks = (
        db.query(PageBlock)
        .filter(PageBlock.page_id.in_([page.id for page in pages]))
        .order_by(PageBlock.position, PageBlock.id)
        .all()
    )
    by_page: dict[str, list[PageBlockOut]] = {page.id: [] for page in pages}
    for block, out in zip(blocks, blocks_out(blocks, viewer, db), strict=True):
        by_page[block.page_id].append(out)
    return [page_out(page, by_page[page.id]) for page in pages]


def get_custom_page_or_404(group_id: str, page_id: str, db: Session, lock: bool = False) -> CustomPage:
    """Looked up inside the group, so another group's page id reads exactly
    like one that doesn't exist."""
    query = db.query(CustomPage).filter(CustomPage.id == page_id, CustomPage.group_id == group_id)
    if lock:
        query = query.with_for_update(key_share=True)
    page = query.first()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found")
    return page


def page_blocks(page: CustomPage, db: Session) -> list[PageBlock]:
    return (
        db.query(PageBlock)
        .filter(PageBlock.page_id == page.id)
        .order_by(PageBlock.position, PageBlock.id)
        .all()
    )


def create_page(group_id: str, title: str, db: Session) -> CustomPage:
    title = _clean_title(title)
    # Picking the slug is what locks the group, so it comes before the count.
    slug = unique_page_slug(group_id, title, db)
    count, last = (
        db.query(func.count(CustomPage.id), func.max(CustomPage.position))
        .filter(CustomPage.group_id == group_id)
        .one()
    )
    if count >= MAX_PAGES_PER_GROUP:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A group can have up to {MAX_PAGES_PER_GROUP} pages of its own. Delete one to make room.",
        )
    page = CustomPage(group_id=group_id, title=title, slug=slug, position=0 if last is None else last + 1)
    db.add(page)
    db.flush()
    return page


def reorder_pages(group_id: str, page_ids: list[str], db: Session) -> None:
    """`page_ids` must be exactly the group's custom pages, see
    `reorder_blocks`. The pages are locked too, so one being deleted right
    now is either gone from the list or waits its turn."""
    db.query(Group.id).filter(Group.id == group_id).with_for_update(key_share=True).first()
    query = db.query(CustomPage).filter(CustomPage.group_id == group_id).order_by(CustomPage.id)
    pages = {page.id: page for page in query.with_for_update(key_share=True)}
    if sorted(page_ids) != sorted(pages):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Someone else just changed this group's pages. Check the latest version and try again.",
        )
    for position, page_id in enumerate(page_ids):
        pages[page_id].position = position


def rename_page(page: CustomPage, title: str) -> None:
    """The slug stays, like a piece's: links already shared keep working."""
    page.title = _clean_title(title)


def delete_page(page: CustomPage, confirmed: int, db: Session) -> None:
    """`confirmed`, here and below, is how many answers the admin agreed to
    lose, see `block_responses`."""
    blocks = db.query(PageBlock).filter(PageBlock.page_id == page.id)
    delete_block_responses([block.id for block in lock_blocks(blocks, db)], confirmed, db)
    blocks.delete(synchronize_session=False)
    db.delete(page)


def add_block(page: CustomPage, block_type: str, config: dict[str, Any], db: Session) -> PageBlock:
    config = _clean_config(block_type, config)
    blocks = page_blocks(page, db)
    if len(blocks) >= MAX_BLOCKS_PER_PAGE:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A page can have up to {MAX_BLOCKS_PER_PAGE} blocks. Delete one, or start another page.",
        )
    block = PageBlock(
        page_id=page.id, type=block_type, config=config, position=blocks[-1].position + 1 if blocks else 0
    )
    db.add(block)
    db.flush()
    return block


def update_block(page: CustomPage, block_id: str, config: dict[str, Any], confirmed: int, db: Session) -> PageBlock:
    block = lock_block_or_404(page, block_id, db)
    reconfigure(block, _clean_config(block.type, config), confirmed, db)
    return block


def delete_block(page: CustomPage, block_id: str, confirmed: int, db: Session) -> None:
    block = lock_block_or_404(page, block_id, db)
    delete_block_responses([block.id], confirmed, db)
    db.delete(block)


def reorder_blocks(page: CustomPage, block_ids: list[str], db: Session) -> list[PageBlock]:
    """`block_ids` must be exactly the page's blocks. If someone added or
    deleted one meanwhile it isn't, and nothing moves."""
    blocks = {block.id: block for block in page_blocks(page, db)}
    if sorted(block_ids) != sorted(blocks):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Someone else just changed this page. Check the latest version and try again.",
        )
    for position, block_id in enumerate(block_ids):
        blocks[block_id].position = position
    return [blocks[block_id] for block_id in block_ids]
