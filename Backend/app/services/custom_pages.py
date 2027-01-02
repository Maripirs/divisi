"""Custom pages and their blocks. Nothing here or in the routes knows one
block type from another: what differs lives in `app/blocks`.

Every change to a page's blocks first locks the page row, and adding a page
locks the group's, so two admins working at once can't end up with the same
position or squeeze past a limit.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.schemas.custom_pages import CustomPageOut, PageBlockOut
from app.blocks.registry import BLOCK_TYPES
from app.db.models import CustomPage, PageAudience, PageBlock
from app.services.clean_urls import unique_page_slug

MAX_PAGES_PER_GROUP = 20
MAX_BLOCKS_PER_PAGE = 30
PAGE_TITLE_MAX_LENGTH = 60


def _invalid(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=detail)


def _clean_title(raw: str) -> str:
    title = " ".join(raw.split())
    if not title:
        raise _invalid("Give the page a title")
    if len(title) > PAGE_TITLE_MAX_LENGTH:
        raise _invalid(f"A page title can be up to {PAGE_TITLE_MAX_LENGTH} characters long")
    return title


def _clean_config(block_type: str, config: dict[str, Any]) -> dict[str, Any]:
    handler = BLOCK_TYPES.get(block_type)
    if handler is None:
        raise _invalid("Unknown block type")
    try:
        return handler.config.model_validate(config).model_dump(mode="json")
    except ValidationError as exc:
        error = exc.errors()[0]
        if error["type"] == "value_error":
            raise _invalid(str(error["ctx"]["error"])) from exc
        where = ".".join(map(str, error["loc"]))
        raise _invalid(f"{where}: {error['msg']}") from exc


def block_out(block: PageBlock) -> PageBlockOut:
    """A type this version doesn't know (written by a newer one) is listed,
    so reordering still works, but its config is held back: only its handler
    would know who may see it."""
    return PageBlockOut(id=block.id, type=block.type, config=block.config if block.type in BLOCK_TYPES else {})


def page_out(page: CustomPage, blocks: list[PageBlock]) -> CustomPageOut:
    return CustomPageOut(
        id=page.id,
        group_id=page.group_id,
        title=page.title,
        slug=page.slug,
        audience=page.audience,
        min_identity=page.min_identity,
        blocks=[block_out(block) for block in blocks],
    )


def custom_pages_out(group_id: str, db: Session, guest: bool = False) -> list[CustomPageOut]:
    """The group's pages with their blocks, in order. With `guest`, only the
    ones open to everyone."""
    query = db.query(CustomPage).filter(CustomPage.group_id == group_id)
    if guest:
        query = query.filter(CustomPage.audience == PageAudience.everyone)
    pages = query.order_by(CustomPage.position, CustomPage.id).all()
    blocks: dict[str, list[PageBlock]] = {page.id: [] for page in pages}
    if pages:
        for block in (
            db.query(PageBlock).filter(PageBlock.page_id.in_(blocks)).order_by(PageBlock.position, PageBlock.id)
        ):
            blocks[block.page_id].append(block)
    return [page_out(page, blocks[page.id]) for page in pages]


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


def _get_block_or_404(page: CustomPage, block_id: str, db: Session) -> PageBlock:
    block = db.query(PageBlock).filter(PageBlock.id == block_id, PageBlock.page_id == page.id).first()
    if block is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Block not found")
    return block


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


def rename_page(page: CustomPage, title: str) -> None:
    """The slug stays, like a piece's: links already shared keep working."""
    page.title = _clean_title(title)


def delete_page(page: CustomPage, db: Session) -> None:
    db.query(PageBlock).filter(PageBlock.page_id == page.id).delete(synchronize_session=False)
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


def update_block(page: CustomPage, block_id: str, config: dict[str, Any], db: Session) -> PageBlock:
    block = _get_block_or_404(page, block_id, db)
    block.config = _clean_config(block.type, config)
    return block


def delete_block(page: CustomPage, block_id: str, db: Session) -> None:
    db.delete(_get_block_or_404(page, block_id, db))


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
