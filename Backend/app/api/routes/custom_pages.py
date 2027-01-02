"""Custom pages: a title plus an ordered stack of blocks (M9).

Any member reads them, only admins write. Guests get the ones open to
everyone from `GET /guest/{join_code}/tabs`. Block types are never named
here: `app/blocks/registry.py` decides what a `type` and its `config` may be.
"""

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.api.schemas.custom_pages import (
    BlockOrderUpdate,
    CustomPageCreate,
    CustomPageOut,
    CustomPageUpdate,
    PageBlockCreate,
    PageBlockOut,
    PageBlockUpdate,
)
from app.db.models import CustomPage, Group, User
from app.db.session import get_db
from app.services import custom_pages as service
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


@router.get("", response_model=list[CustomPageOut])
def list_custom_pages(
    group_id: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
) -> list[CustomPageOut]:
    get_group_or_404(group_id, db)
    require_member(group_id, current_user, db)
    return service.custom_pages_out(group_id, db)


@router.post("", response_model=CustomPageOut, status_code=status.HTTP_201_CREATED)
def create_custom_page(
    payload: CustomPageCreate, group: Group = Depends(_admin_group), db: Session = Depends(get_db)
) -> CustomPageOut:
    """Empty, members only, after the group's other custom pages."""
    page = service.create_page(group.id, payload.title, db)
    db.commit()
    return service.page_out(page, [])


@router.patch("/{page_id}", response_model=CustomPageOut)
def update_custom_page(
    payload: CustomPageUpdate, page: CustomPage = Depends(_admin_page), db: Session = Depends(get_db)
) -> CustomPageOut:
    if payload.title is not None:
        service.rename_page(page, payload.title)
    if payload.audience is not None:
        page.audience = payload.audience
    if payload.min_identity is not None:
        page.min_identity = payload.min_identity
    db.commit()
    return service.page_out(page, service.page_blocks(page, db))


@router.delete("/{page_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_custom_page(page: CustomPage = Depends(_admin_page), db: Session = Depends(get_db)) -> None:
    """For good, blocks included: a custom page has no "off"."""
    service.delete_page(page, db)
    db.commit()


@router.post("/{page_id}/blocks", response_model=PageBlockOut, status_code=status.HTTP_201_CREATED)
def add_block(
    payload: PageBlockCreate, page: CustomPage = Depends(_admin_page), db: Session = Depends(get_db)
) -> PageBlockOut:
    block = service.add_block(page, payload.type, payload.config, db)
    db.commit()
    return service.block_out(block)


@router.put("/{page_id}/blocks/order", response_model=list[PageBlockOut])
def reorder_blocks(
    payload: BlockOrderUpdate, page: CustomPage = Depends(_admin_page), db: Session = Depends(get_db)
) -> list[PageBlockOut]:
    blocks = service.reorder_blocks(page, payload.block_ids, db)
    db.commit()
    return [service.block_out(block) for block in blocks]


@router.patch("/{page_id}/blocks/{block_id}", response_model=PageBlockOut)
def update_block(
    block_id: str,
    payload: PageBlockUpdate,
    page: CustomPage = Depends(_admin_page),
    db: Session = Depends(get_db),
) -> PageBlockOut:
    """Replaces the whole config. A block never changes type."""
    block = service.update_block(page, block_id, payload.config, db)
    db.commit()
    return service.block_out(block)


@router.delete("/{page_id}/blocks/{block_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_block(block_id: str, page: CustomPage = Depends(_admin_page), db: Session = Depends(get_db)) -> None:
    service.delete_block(page, block_id, db)
    db.commit()
