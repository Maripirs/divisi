"""M8: deleting a whole group and every row that belongs to it.

No DB-level cascades in this codebase (see `models.py`), so every child row
is deleted by hand, leaves first. Two kinds of row have no foreign key to
complain if they're missed: a group's pieces (`Piece.owner_id` is
polymorphic) and, in the migrated database, `carpool_events.group_id`.
`tests/test_group_deletion.py` fails if a new FK to `groups.id` shows up
that this doesn't know about.

Real accounts always survive. An anonymous participant (a guest's row,
reachable only through this group's pages) goes too, but only when nothing
ties it to another group.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.db.models import (
    BlockResponse,
    CarpoolEvent,
    CustomPage,
    Distribution,
    Group,
    GroupMembership,
    GroupPageSettings,
    GroupResource,
    Homework,
    OwnerType,
    PageBlock,
    Piece,
    PieceRehearsalNote,
    ResponsibilityRole,
    ResponsibilitySchedule,
    ResponsibilitySignup,
    SetList,
    SetListItem,
    Team,
    TeamRole,
    User,
    WeeklyNote,
)
from app.services.accounts import delete_user_and_owned_data, has_activity
from app.services.block_responses import lock_blocks
from app.services.pieces import DeletedPieceFiles, delete_piece_rows
from app.services.season import SeasonResetCategories, reset_season

# Every model with a `group_id`, in an order Postgres accepts once the
# pieces and the grandchildren below are gone.
GROUP_ROWS = (
    Homework,
    PieceRehearsalNote,
    WeeklyNote,
    CarpoolEvent,
    ResponsibilitySchedule,
    Team,
    SetList,
    Distribution,
    GroupResource,
    CustomPage,
    GroupPageSettings,
    GroupMembership,
)


def delete_group_rows(group: Group, db: Session) -> DeletedPieceFiles:
    """Delete `group` and all its rows. Flushed, not committed: the caller
    commits, then passes the result to `reclaim_piece_files`."""
    group_id = group.id
    # Blocks anyone adding rows to the group until this commits.
    db.refresh(group, with_for_update=True)

    guests = (
        db.query(User)
        .join(GroupMembership, GroupMembership.user_id == User.id)
        .filter(GroupMembership.group_id == group_id, User.is_anonymous.is_(True))
        .all()
    )

    # Dated content and everything under it: carpool posts with their claims,
    # responsibility dates with their signups, team signups.
    reset_season(
        group_id,
        SeasonResetCategories(
            homework=True, carpool=True, weekly_notes=True, responsibilities=True, team_signups=True
        ),
        db,
    )

    piece_ids = [
        row[0]
        for row in db.query(Piece.id).filter(Piece.owner_type == OwnerType.group, Piece.owner_id == group_id)
    ]
    files = delete_piece_rows(piece_ids, db)

    # What the season reset keeps on purpose: roles, set list entries, and
    # the blocks of custom pages with their answers.
    schedule_ids = db.query(ResponsibilitySchedule.id).filter(ResponsibilitySchedule.group_id == group_id)
    role_ids = db.query(ResponsibilityRole.id).filter(ResponsibilityRole.schedule_id.in_(schedule_ids))
    team_ids = db.query(Team.id).filter(Team.group_id == group_id)
    set_list_ids = db.query(SetList.id).filter(SetList.group_id == group_id)
    page_ids = db.query(CustomPage.id).filter(CustomPage.group_id == group_id)
    # Nobody can answer between the two deletes below.
    block_ids = [
        block.id for block in lock_blocks(db.query(PageBlock).filter(PageBlock.page_id.in_(page_ids)), db)
    ]
    for column, ids in (
        (ResponsibilitySignup.role_id, role_ids),
        (ResponsibilityRole.schedule_id, schedule_ids),
        (TeamRole.team_id, team_ids),
        (SetListItem.set_list_id, set_list_ids),
        (BlockResponse.block_id, block_ids),
        (PageBlock.page_id, page_ids),
    ):
        db.query(column.class_).filter(column.in_(ids)).delete(synchronize_session=False)

    for model in GROUP_ROWS:
        db.query(model).filter(model.group_id == group_id).delete(synchronize_session=False)
    db.query(Group).filter(Group.id == group_id).delete(synchronize_session=False)
    db.flush()

    for guest in guests:
        if not _has_ties_elsewhere(guest, db):
            delete_user_and_owned_data(db, guest)
    return files


def _has_ties_elsewhere(guest: User, db: Session) -> bool:
    """Asked once the group's own rows are gone, so anything left is from
    somewhere else."""
    return (
        db.query(GroupMembership.id).filter(GroupMembership.user_id == guest.id).first() is not None
        or db.query(Piece.id).filter(Piece.owner_type == OwnerType.user, Piece.owner_id == guest.id).first()
        is not None
        or has_activity(db, guest)
    )
