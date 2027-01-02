"""The "Start new season" reset: an admin's one-shot clear-out of a
group's dated, season-bound data.

Each category is opt-in per call (`SeasonResetCategories`), and everything
happens in the caller's one transaction: nothing is committed here, so a
failure halfway through leaves the group exactly as it was. Deletions are
permanent, same as the per-row delete routes they mirror; the one
non-destructive category is `archive_pieces`, which only sets
`Piece.archived_at`.

What survives on purpose: the *structure* a new season reuses.
Responsibility schedules and their roles, teams and their roles, custom
pages, their blocks and the answers to them, and the standing carpool board (`CarpoolEvent.is_standing`, emptied but kept, since
`app.services.carpool.get_or_create_standing_event` would just recreate it).

No DB-level cascades in this codebase (see `models.py`), so every child row
is deleted by hand, leaves first, same ordering discipline as
`app/services/accounts.py` and `app/services/pieces.py`'s `delete_piece`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.db.models import (
    CarpoolEvent,
    CarpoolPost,
    CarpoolRiderInterest,
    CarpoolSeatClaim,
    Homework,
    OwnerType,
    Piece,
    PieceRehearsalNote,
    ResponsibilityDate,
    ResponsibilityDateSchedule,
    ResponsibilitySchedule,
    ResponsibilitySignup,
    Team,
    TeamRole,
    TeamSignup,
    WeeklyNote,
)


@dataclass(frozen=True)
class SeasonResetCategories:
    homework: bool = False
    carpool: bool = False
    weekly_notes: bool = False
    responsibilities: bool = False
    team_signups: bool = False
    archive_pieces: bool = False


def _reset_homework(group_id: str, db: Session) -> int:
    return db.query(Homework).filter(Homework.group_id == group_id).delete(synchronize_session=False)


def _reset_carpool(group_id: str, db: Session) -> dict[str, int]:
    """Every post (and its claims/interests) on every event, standing board
    included, then every dated event. The standing event row itself stays."""
    event_ids = [row[0] for row in db.query(CarpoolEvent.id).filter(CarpoolEvent.group_id == group_id)]
    post_ids = (
        [row[0] for row in db.query(CarpoolPost.id).filter(CarpoolPost.event_id.in_(event_ids))]
        if event_ids
        else []
    )
    claims = interests = posts = 0
    if post_ids:
        claims = db.query(CarpoolSeatClaim).filter(CarpoolSeatClaim.driver_post_id.in_(post_ids)).delete(
            synchronize_session=False
        )
        interests = db.query(CarpoolRiderInterest).filter(
            CarpoolRiderInterest.rider_post_id.in_(post_ids)
        ).delete(synchronize_session=False)
        posts = db.query(CarpoolPost).filter(CarpoolPost.id.in_(post_ids)).delete(synchronize_session=False)
    events = db.query(CarpoolEvent).filter(
        CarpoolEvent.group_id == group_id, CarpoolEvent.is_standing.is_(False)
    ).delete(synchronize_session=False)
    return {"events": events, "posts": posts, "seat_claims": claims, "rider_interests": interests}


def _reset_weekly_notes(group_id: str, db: Session) -> int:
    """A promoted `PieceRehearsalNote` outlives its source weekly note by
    design, but its `source_weekly_note_id` is a real FK, so it's nulled
    first or Postgres would refuse the delete."""
    note_ids = [row[0] for row in db.query(WeeklyNote.id).filter(WeeklyNote.group_id == group_id)]
    if not note_ids:
        return 0
    db.query(PieceRehearsalNote).filter(PieceRehearsalNote.source_weekly_note_id.in_(note_ids)).update(
        {PieceRehearsalNote.source_weekly_note_id: None}, synchronize_session=False
    )
    return db.query(WeeklyNote).filter(WeeklyNote.id.in_(note_ids)).delete(synchronize_session=False)


def _reset_responsibilities(group_id: str, db: Session) -> dict[str, int]:
    """Every date attached to one of this group's schedules, with its
    signups and schedule links. A `ResponsibilityDate` has no `group_id` of
    its own; it belongs to a group only through `ResponsibilityDateSchedule`,
    same lookup `list_group_dates` uses."""
    schedule_ids = [
        row[0]
        for row in db.query(ResponsibilitySchedule.id).filter(ResponsibilitySchedule.group_id == group_id)
    ]
    if not schedule_ids:
        return {"dates": 0, "signups": 0}
    date_ids = list(
        {
            row[0]
            for row in db.query(ResponsibilityDateSchedule.date_id).filter(
                ResponsibilityDateSchedule.schedule_id.in_(schedule_ids)
            )
        }
    )
    if not date_ids:
        return {"dates": 0, "signups": 0}
    signups = db.query(ResponsibilitySignup).filter(ResponsibilitySignup.date_id.in_(date_ids)).delete(
        synchronize_session=False
    )
    db.query(ResponsibilityDateSchedule).filter(ResponsibilityDateSchedule.date_id.in_(date_ids)).delete(
        synchronize_session=False
    )
    dates = db.query(ResponsibilityDate).filter(ResponsibilityDate.id.in_(date_ids)).delete(
        synchronize_session=False
    )
    return {"dates": dates, "signups": signups}


def _reset_team_signups(group_id: str, db: Session) -> int:
    role_ids = [
        row[0]
        for row in db.query(TeamRole.id).join(Team, TeamRole.team_id == Team.id).filter(Team.group_id == group_id)
    ]
    if not role_ids:
        return 0
    return db.query(TeamSignup).filter(TeamSignup.role_id.in_(role_ids)).delete(synchronize_session=False)


def _archive_pieces(group_id: str, db: Session) -> int:
    return (
        db.query(Piece)
        .filter(
            Piece.owner_type == OwnerType.group,
            Piece.owner_id == group_id,
            Piece.archived_at.is_(None),
        )
        .update({Piece.archived_at: datetime.now(timezone.utc)}, synchronize_session=False)
    )


def reset_season(group_id: str, categories: SeasonResetCategories, db: Session) -> dict:
    """Run every selected category against one group and return per-category
    counts (`None` for a category that wasn't selected). Does not commit:
    the route commits once, after everything succeeded."""
    return {
        "homework": _reset_homework(group_id, db) if categories.homework else None,
        "carpool": _reset_carpool(group_id, db) if categories.carpool else None,
        "weekly_notes": _reset_weekly_notes(group_id, db) if categories.weekly_notes else None,
        "responsibilities": _reset_responsibilities(group_id, db) if categories.responsibilities else None,
        "team_signups": _reset_team_signups(group_id, db) if categories.team_signups else None,
        "archived_pieces": _archive_pieces(group_id, db) if categories.archive_pieces else None,
    }
