"""A group's dated lists, the same for members and guests. Who may read them
is the route's business."""

from sqlalchemy.orm import Session

from app.api.schemas import HomeworkOut, WeeklyNoteOut
from app.db.models import Group, Homework, WeeklyNote
from app.services.demo import past_dates, upcoming_dates


def list_homework(group: Group, db: Session) -> list[HomeworkOut]:
    """Soonest due first, undated last."""
    rows = (
        db.query(Homework)
        .filter(Homework.group_id == group.id)
        .order_by(Homework.due_date.asc().nulls_last(), Homework.created_at.asc())
        .all()
    )
    dates = upcoming_dates(group, [row.due_date for row in rows])
    return [
        HomeworkOut.model_validate(row).model_copy(update={"due_date": date})
        for row, date in zip(rows, dates, strict=True)
    ]


def list_weekly_notes(group: Group, db: Session) -> list[WeeklyNoteOut]:
    """Newest first."""
    rows = (
        db.query(WeeklyNote)
        .filter(WeeklyNote.group_id == group.id)
        .order_by(WeeklyNote.note_date.desc(), WeeklyNote.created_at.desc())
        .all()
    )
    dates = past_dates(group, [row.note_date for row in rows])
    return [
        WeeklyNoteOut.model_validate(row).model_copy(update={"note_date": date})
        for row, date in zip(rows, dates, strict=True)
    ]
