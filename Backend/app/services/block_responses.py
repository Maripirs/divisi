"""Answers to the blocks of custom pages: writing, reading, moving and
deleting them. Nothing here knows one block type from another: a type's
`BlockHandler` says what it accepts and what each viewer may see.

Every write first locks the block's row. That is what makes a limit, and one
answer per person on a single-choice block, hold when people answer at once:
the database only enforces one row per block, item and person.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from typing import Any

from fastapi import HTTPException, status
from pydantic import BaseModel, ValidationError
from sqlalchemy.orm import Query, Session

from app.api.schemas.custom_pages import PageBlockOut
from app.blocks.base import Response, ResponseRules, Viewer
from app.blocks.registry import BLOCK_TYPES
from app.db.models import BlockResponse, CustomPage, PageBlock, User


def invalid(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=detail)


def validated(schema: type[BaseModel], data: dict[str, Any]) -> dict[str, Any]:
    """`data` as `schema` wants it stored, or a 422 with one sentence."""
    try:
        return schema.model_validate(data).model_dump(mode="json")
    except ValidationError as exc:
        error = exc.errors()[0]
        if error["type"] == "value_error":
            raise invalid(str(error["ctx"]["error"])) from exc
        where = ".".join(map(str, error["loc"]))
        raise invalid(f"{where}: {error['msg']}") from exc


def _rules(block_type: str, config: dict[str, Any]) -> ResponseRules:
    handler = BLOCK_TYPES.get(block_type)
    if handler is None or handler.rules is None:
        return ResponseRules(limits={})
    return handler.rules(handler.config.model_validate(config))


# --- Reading ---


def blocks_out(blocks: list[PageBlock], viewer: Viewer, db: Session) -> list[PageBlockOut]:
    """Every block with its answers as `viewer` may see them, in one query
    however many blocks there are.

    A type this version doesn't know (written by a newer one) is listed, so
    reordering still works, but its config and answers are held back: only
    its handler would know who may see them."""
    rows: dict[str, list[Response]] = {block.id: [] for block in blocks}
    if blocks:
        for row, name in (
            db.query(BlockResponse, User.name)
            .join(User, User.id == BlockResponse.user_id)
            .filter(BlockResponse.block_id.in_(rows))
            .order_by(BlockResponse.created_at, BlockResponse.id)
        ):
            rows[row.block_id].append(Response(row.id, row.item_id, row.user_id, name, row.value))

    out = []
    for block in blocks:
        handler, responses = BLOCK_TYPES.get(block.type), rows[block.id]
        out.append(
            PageBlockOut(
                id=block.id,
                type=block.type,
                config=block.config if handler else {},
                responses=handler.responses(responses, viewer) if handler and handler.rules else None,
                response_count=len(responses),
            )
        )
    return out


def block_out(block: PageBlock, viewer: Viewer, db: Session) -> PageBlockOut:
    return blocks_out([block], viewer, db)[0]


# --- Answering ---


def lock_blocks(blocks: Query, db: Session) -> list[PageBlock]:
    """The blocks `blocks` finds, locked until this request commits and read
    fresh. Always in the same order, so two callers can't deadlock."""
    return blocks.order_by(PageBlock.id).populate_existing().with_for_update(key_share=True).all()


def lock_block_or_404(page: CustomPage, block_id: str, db: Session) -> PageBlock:
    found = lock_blocks(db.query(PageBlock).filter(PageBlock.id == block_id, PageBlock.page_id == page.id), db)
    if not found:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Block not found")
    return found[0]


def respond(block: PageBlock, item_id: str, user: User, value: dict[str, Any], viewer: Viewer, db: Session) -> None:
    """Record `user`'s answer on a locked `block`. Answering again replaces
    the value, so a repeated request is harmless. Flushed, not committed."""
    rules = _rules(block.type, block.config)
    if item_id not in rules.limits:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="This is no longer on the page")
    value = validated(BLOCK_TYPES[block.type].value, value)

    mine = (
        db.query(BlockResponse).filter(BlockResponse.block_id == block.id, BlockResponse.user_id == user.id).all()
    )
    existing = next((row for row in mine if row.item_id == item_id), None)
    if existing is not None:
        existing.value = value
    else:
        limit = rules.limits[item_id]
        taken = db.query(BlockResponse).filter(
            BlockResponse.block_id == block.id, BlockResponse.item_id == item_id
        )
        if limit is not None and taken.count() >= limit:
            # With the block as it is now, so the page can show it at once.
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": "item_full", "block": block_out(block, viewer, db).model_dump(mode="json")},
            )
        db.add(BlockResponse(block_id=block.id, item_id=item_id, user_id=user.id, value=value))
    if rules.single:
        for row in mine:
            if row is not existing:
                db.delete(row)
    db.flush()


def withdraw(block: PageBlock, item_id: str, user: User, db: Session) -> None:
    db.query(BlockResponse).filter(
        BlockResponse.block_id == block.id, BlockResponse.item_id == item_id, BlockResponse.user_id == user.id
    ).delete(synchronize_session=False)


def remove_response(block: PageBlock, response_id: str, db: Session) -> None:
    """An admin taking someone else off."""
    handler = BLOCK_TYPES.get(block.type)
    if handler is None or not handler.admin_removes:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the person who answered can undo it")
    removed = (
        db.query(BlockResponse)
        .filter(BlockResponse.id == response_id, BlockResponse.block_id == block.id)
        .delete(synchronize_session=False)
    )
    if not removed:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Response not found")


# --- What an admin's edit does to the answers ---


def _delete_confirmed(responses: Query, confirmed: int) -> None:
    """Delete answers along with what they answered, unless there are more
    than the `confirmed` ones the admin agreed to lose. The number, rather
    than a yes, is what covers answers that came in since they were asked.
    The Frontend matches on the prefix and asks (again)."""
    count = responses.count()
    if count > confirmed:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"CONFIRM_RESPONSES:{count}: This would also delete {count} responses",
        )
    responses.delete(synchronize_session=False)


def reconfigure(block: PageBlock, config: dict[str, Any], confirmed: int, db: Session) -> None:
    """Give a locked `block` a new, already validated `config`."""
    rules = _rules(block.type, config)
    answers = db.query(BlockResponse).filter(BlockResponse.block_id == block.id)
    _delete_confirmed(answers.filter(BlockResponse.item_id.not_in(list(rules.limits))), confirmed)
    if rules.single:
        picks = Counter(row[0] for row in answers.with_entities(BlockResponse.user_id))
        several = sum(1 for count in picks.values() if count > 1)
        if several:
            # Nobody but the voter can say which of their picks to keep.
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"SEVERAL_ANSWERS:{several}: {several} people already picked more than one",
            )
    block.config = config


def delete_block_responses(block_ids: Iterable[str], confirmed: int, db: Session) -> None:
    """For blocks about to be deleted. Lock them first."""
    _delete_confirmed(db.query(BlockResponse).filter(BlockResponse.block_id.in_(list(block_ids))), confirmed)


# --- Two people becoming one ---


def merge_responses(source: User, target: User, db: Session) -> None:
    """Move `source`'s answers to `target`, whose own answer wins wherever
    only one can stay: the same item, or any item of a single-choice block.
    Nobody new joins an item, so no limit can break."""
    answered = db.query(BlockResponse.block_id).filter(BlockResponse.user_id == source.id)
    for block in lock_blocks(db.query(PageBlock).filter(PageBlock.id.in_(answered)), db):
        rows = (
            db.query(BlockResponse)
            .filter(BlockResponse.block_id == block.id, BlockResponse.user_id.in_([source.id, target.id]))
            .order_by(BlockResponse.created_at, BlockResponse.id)
            .all()
        )
        held = {row.item_id for row in rows if row.user_id == target.id}
        single = _rules(block.type, block.config).single
        for row in rows:
            if row.user_id == target.id:
                continue
            if row.item_id in held or (single and held):
                db.delete(row)
            else:
                row.user_id = target.id
                held.add(row.item_id)
    db.flush()
