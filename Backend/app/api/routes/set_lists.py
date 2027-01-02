"""Set lists: named, admin-ordered lists of a group's pieces, opened as the
full-screen performance view.

They live on the Tracks page, so turning that page off shuts members out
with a 403. The group page also reads that 403 as "Tracks is off".

Any member may read them; only an admin of the group may create, rename,
reorder, or delete one. A member never sees an item whose piece is archived
or not yet distributed to the group (the piece itself would 404 for them),
while an admin does, so that saving a new order can't silently drop it.
"""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.api.schemas import SetListCreate, SetListItemOut, SetListOut, SetListUpdate
from app.db.models import (
    Distribution,
    GroupPage,
    GroupRole,
    OwnerType,
    Piece,
    PieceVersion,
    SetList,
    SetListItem,
    User,
)
from app.db.session import get_db
from app.services.common import get_or_404
from app.services.groups import get_group_or_404, group_role, require_admin, require_member
from app.services.pages import require_member_page_access

router = APIRouter(tags=["set-lists"])


def _set_list_or_404(set_list_id: str, db: Session) -> SetList:
    return get_or_404(db, SetList, set_list_id, "Set list not found")


def _to_out(set_lists: list[SetList], group_id: str, user: User, db: Session) -> list[SetListOut]:
    """All of one group's `set_lists` with their items, in a fixed number of
    queries however many lists or pieces there are."""
    is_admin = group_role(group_id, user.id, db) == GroupRole.admin
    rows = (
        db.query(SetListItem, Piece)
        .join(Piece, SetListItem.piece_id == Piece.id)
        .filter(SetListItem.set_list_id.in_([s.id for s in set_lists]))
        .order_by(SetListItem.position)
        .all()
    )
    versions: dict[str, PieceVersion] = {}
    for version in (
        db.query(PieceVersion)
        .join(Distribution, Distribution.piece_version_id == PieceVersion.id)
        .filter(
            Distribution.group_id == group_id,
            PieceVersion.piece_id.in_({piece.id for _item, piece in rows}),
        )
        .order_by(Distribution.distributed_at.desc())
    ):
        versions.setdefault(version.piece_id, version)

    items: dict[str, list[SetListItemOut]] = {s.id: [] for s in set_lists}
    for item, piece in rows:
        version = versions.get(piece.id)
        if not is_admin and (version is None or piece.archived_at is not None):
            continue
        items[item.set_list_id].append(
            SetListItemOut(
                id=item.id,
                piece_id=piece.id,
                title=piece.title,
                composer=piece.composer,
                version_id=version.id if version else None,
                has_music=version is not None and version.file_path is not None,
                has_pdf=version is not None and version.pdf_file_path is not None,
                archived=piece.archived_at is not None,
            )
        )
    return [
        SetListOut(id=s.id, group_id=s.group_id, name=s.name, created_at=s.created_at, items=items[s.id])
        for s in set_lists
    ]


def _replace_items(set_list: SetList, piece_ids: list[str], db: Session) -> None:
    wanted = set(piece_ids)
    owned = {
        row[0]
        for row in db.query(Piece.id).filter(
            Piece.id.in_(wanted), Piece.owner_type == OwnerType.group, Piece.owner_id == set_list.group_id
        )
    }
    if wanted - owned:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Every piece must belong to this group"
        )
    db.query(SetListItem).filter(SetListItem.set_list_id == set_list.id).delete(synchronize_session=False)
    db.add_all(
        SetListItem(set_list_id=set_list.id, piece_id=piece_id, position=position)
        for position, piece_id in enumerate(piece_ids)
    )


@router.get("/groups/{group_id}/set-lists", response_model=list[SetListOut])
def list_set_lists(
    group_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[SetListOut]:
    get_group_or_404(group_id, db)
    require_member(group_id, current_user, db)
    require_member_page_access(group_id, GroupPage.tracks, current_user.id, db)
    set_lists = (
        db.query(SetList).filter(SetList.group_id == group_id).order_by(SetList.created_at.desc()).all()
    )
    return _to_out(set_lists, group_id, current_user, db)


@router.post("/groups/{group_id}/set-lists", response_model=SetListOut, status_code=status.HTTP_201_CREATED)
def create_set_list(
    group_id: str,
    payload: SetListCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> SetListOut:
    get_group_or_404(group_id, db)
    require_admin(group_id, current_user, db)
    set_list = SetList(group_id=group_id, name=payload.name, created_by=current_user.id)
    db.add(set_list)
    db.flush()
    _replace_items(set_list, payload.piece_ids, db)
    db.commit()
    return _to_out([set_list], group_id, current_user, db)[0]


@router.get("/set-lists/{set_list_id}", response_model=SetListOut)
def get_set_list(
    set_list_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> SetListOut:
    set_list = _set_list_or_404(set_list_id, db)
    require_member(set_list.group_id, current_user, db)
    require_member_page_access(set_list.group_id, GroupPage.tracks, current_user.id, db)
    return _to_out([set_list], set_list.group_id, current_user, db)[0]


@router.patch("/set-lists/{set_list_id}", response_model=SetListOut)
def update_set_list(
    set_list_id: str,
    payload: SetListUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> SetListOut:
    set_list = _set_list_or_404(set_list_id, db)
    require_admin(set_list.group_id, current_user, db)
    if payload.name is not None:
        set_list.name = payload.name
    if payload.piece_ids is not None:
        _replace_items(set_list, payload.piece_ids, db)
    db.commit()
    return _to_out([set_list], set_list.group_id, current_user, db)[0]


@router.delete("/set-lists/{set_list_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_set_list(
    set_list_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    set_list = _set_list_or_404(set_list_id, db)
    require_admin(set_list.group_id, current_user, db)
    db.query(SetListItem).filter(SetListItem.set_list_id == set_list.id).delete(synchronize_session=False)
    db.delete(set_list)
    db.commit()
