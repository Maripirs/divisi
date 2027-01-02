"""Custom pages: a title plus an ordered stack of blocks (M9).

Any member reads and answers them, only admins edit. Guests get the ones open
to everyone from `GET /guest/{join_code}/tabs`, and answer them through
`app/api/routes/guest.py`. Block types are never named here:
`app/blocks/registry.py` decides what a `type`, its `config` and its
responses may be.
"""

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.api.schemas.custom_pages import (
    BlockOrderUpdate,
    BlockResponseIn,
    CustomPageCreate,
    CustomPageOrderUpdate,
    CustomPageOut,
    CustomPageUpdate,
    PageBlockCreate,
    PageBlockOut,
    PageBlockUpdate,
)
from app.blocks.base import Viewer
from app.db.models import CustomPage, Group, PageBlock, User
from app.db.session import get_db
from app.services import block_responses
from app.services import custom_pages as service
from app.services.actors import is_group_admin
from app.services.groups import get_group_or_404, require_admin, require_member

router = APIRouter(prefix="/groups/{group_id}/custom-pages", tags=["custom-pages"])


def _admin_group(
    group_id: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
) -> Group:
    group = get_group_or_404(group_id, db)
    require_admin(group_id, current_user, db)
    return group


def _admin_page(page_id: str, group: Group = Depends(_admin_group), db: Session = Depends(get_db)) -> CustomPage:
    """The page, locked until this request commits."""
    return service.get_custom_page_or_404(group.id, page_id, db, lock=True)


def _viewer(
    group_id: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
) -> Viewer:
    """The caller, who has to be in the group."""
    get_group_or_404(group_id, db)
    require_member(group_id, current_user, db)
    return Viewer(user_id=current_user.id, is_admin=is_group_admin(group_id, current_user, db))


# How many answers the admin agreed to lose along with what they answered.
RemoveResponses = Query(0, ge=0)


@router.get("", response_model=list[CustomPageOut])
def list_custom_pages(
    group_id: str, viewer: Viewer = Depends(_viewer), db: Session = Depends(get_db)
) -> list[CustomPageOut]:
    return service.custom_pages_out(group_id, viewer, db)


@router.post("", response_model=CustomPageOut, status_code=status.HTTP_201_CREATED)
def create_custom_page(
    payload: CustomPageCreate, group: Group = Depends(_admin_group), db: Session = Depends(get_db)
) -> CustomPageOut:
    """Empty, members only, after the group's other custom pages."""
    page = service.create_page(group.id, payload.title, db)
    db.commit()
    return service.page_out(page, [])


@router.put("/order", status_code=status.HTTP_204_NO_CONTENT)
def reorder_custom_pages(
    payload: CustomPageOrderUpdate, group: Group = Depends(_admin_group), db: Session = Depends(get_db)
) -> None:
    """Only among themselves: the built-in pages keep their places."""
    service.reorder_pages(group.id, payload.page_ids, db)
    db.commit()


@router.patch("/{page_id}", response_model=CustomPageOut)
def update_custom_page(
    payload: CustomPageUpdate,
    page: CustomPage = Depends(_admin_page),
    viewer: Viewer = Depends(_viewer),
    db: Session = Depends(get_db),
) -> CustomPageOut:
    if payload.title is not None:
        service.rename_page(page, payload.title)
    if payload.audience is not None:
        page.audience = payload.audience
    if payload.min_identity is not None:
        page.min_identity = payload.min_identity
    db.commit()
    return service.page_out(page, block_responses.blocks_out(service.page_blocks(page, db), viewer, db))


@router.delete("/{page_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_custom_page(
    remove_responses: int = RemoveResponses,
    page: CustomPage = Depends(_admin_page),
    db: Session = Depends(get_db),
) -> None:
    """For good, blocks included: a custom page has no "off"."""
    service.delete_page(page, remove_responses, db)
    db.commit()


@router.post("/{page_id}/blocks", response_model=PageBlockOut, status_code=status.HTTP_201_CREATED)
def add_block(
    payload: PageBlockCreate,
    page: CustomPage = Depends(_admin_page),
    viewer: Viewer = Depends(_viewer),
    db: Session = Depends(get_db),
) -> PageBlockOut:
    block = service.add_block(page, payload.type, payload.config, db)
    db.commit()
    return block_responses.block_out(block, viewer, db)


@router.put("/{page_id}/blocks/order", response_model=list[PageBlockOut])
def reorder_blocks(
    payload: BlockOrderUpdate,
    page: CustomPage = Depends(_admin_page),
    viewer: Viewer = Depends(_viewer),
    db: Session = Depends(get_db),
) -> list[PageBlockOut]:
    blocks = service.reorder_blocks(page, payload.block_ids, db)
    db.commit()
    return block_responses.blocks_out(blocks, viewer, db)


@router.patch("/{page_id}/blocks/{block_id}", response_model=PageBlockOut)
def update_block(
    block_id: str,
    payload: PageBlockUpdate,
    page: CustomPage = Depends(_admin_page),
    viewer: Viewer = Depends(_viewer),
    db: Session = Depends(get_db),
) -> PageBlockOut:
    """Replaces the whole config. A block never changes type."""
    block = service.update_block(page, block_id, payload.config, payload.remove_responses, db)
    db.commit()
    return block_responses.block_out(block, viewer, db)


@router.delete("/{page_id}/blocks/{block_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_block(
    block_id: str,
    remove_responses: int = RemoveResponses,
    page: CustomPage = Depends(_admin_page),
    db: Session = Depends(get_db),
) -> None:
    service.delete_block(page, block_id, remove_responses, db)
    db.commit()


# --- Answers. Each route replies with the block as the caller now sees it. ---


def _member_block(
    group_id: str, page_id: str, block_id: str, viewer: Viewer = Depends(_viewer), db: Session = Depends(get_db)
) -> PageBlock:
    """The block, locked until this request commits."""
    return block_responses.lock_block_or_404(service.get_custom_page_or_404(group_id, page_id, db), block_id, db)


@router.put("/{page_id}/blocks/{block_id}/items/{item_id}/response", response_model=PageBlockOut)
def respond(
    item_id: str,
    payload: BlockResponseIn,
    block: PageBlock = Depends(_member_block),
    viewer: Viewer = Depends(_viewer),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> PageBlockOut:
    """Answer one item as yourself. 409 with `{code: "item_full", block}` when
    it has no room left."""
    block_responses.respond(block, item_id, current_user, payload.value, viewer, db)
    db.commit()
    return block_responses.block_out(block, viewer, db)


@router.delete("/{page_id}/blocks/{block_id}/items/{item_id}/response", response_model=PageBlockOut)
def withdraw_response(
    item_id: str,
    block: PageBlock = Depends(_member_block),
    viewer: Viewer = Depends(_viewer),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> PageBlockOut:
    block_responses.withdraw(block, item_id, current_user, db)
    db.commit()
    return block_responses.block_out(block, viewer, db)


@router.delete("/{page_id}/blocks/{block_id}/responses/{response_id}", response_model=PageBlockOut)
def remove_someones_response(
    block_id: str,
    response_id: str,
    page: CustomPage = Depends(_admin_page),
    viewer: Viewer = Depends(_viewer),
    db: Session = Depends(get_db),
) -> PageBlockOut:
    """Admin-only, and only on types that allow it."""
    block = block_responses.lock_block_or_404(page, block_id, db)
    block_responses.remove_response(block, response_id, db)
    db.commit()
    return block_responses.block_out(block, viewer, db)
