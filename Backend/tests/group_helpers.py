"""A group with at least one row in every table that can belong to one.
Plain ORM against whatever session it's given, so the same seed also runs
on a migrated Postgres."""

from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import select

from app.db.models import (
    Annotation,
    AnnotationShare,
    BlockResponse,
    CarpoolEvent,
    CarpoolPost,
    CarpoolPostKind,
    CarpoolRiderInterest,
    CarpoolSeatClaim,
    CustomPage,
    Distribution,
    Group,
    GroupMembership,
    GroupResource,
    GroupRole,
    Homework,
    OmrJob,
    OwnerType,
    PageBlock,
    Piece,
    PieceMarkupMark,
    PieceRehearsalNote,
    PieceVersion,
    ResponsibilityDate,
    ResponsibilityDateSchedule,
    ResponsibilityRole,
    ResponsibilitySchedule,
    ResponsibilitySignup,
    SetList,
    SetListItem,
    Team,
    TeamRole,
    TeamSignup,
    User,
    VersionSource,
    WeeklyNote,
)
from app.db.session import Base
from app.services.pages import seed_default_page_settings

NOW = datetime(2026, 9, 1, 19, 0, tzinfo=timezone.utc)


def add(db, row):
    db.add(row)
    db.flush()
    return row


def make_user(db, name, anonymous=False, **fields):
    return add(
        db,
        User(
            email=f"{name.lower()}-{uuid4().hex[:8]}@example.com",
            name=name,
            hashed_password="x",
            is_anonymous=anonymous,
            **fields,
        ),
    )


def populate_group(db, name, admin, member, guest, version_file=None, pdf_file=None, scan_file="scan.pdf"):
    """`member` and `guest` are on every kind of row a person can own."""
    group = add(db, Group(name=name, join_code=uuid4().hex[:8]))
    add(db, GroupMembership(group_id=group.id, user_id=admin.id, role=GroupRole.admin))
    add(db, GroupMembership(group_id=group.id, user_id=member.id, role=GroupRole.member))
    add(db, GroupMembership(group_id=group.id, user_id=guest.id, role=GroupRole.member, is_guest=True))
    seed_default_page_settings(group.id, db)
    add(db, GroupResource(group_id=group.id, label="Drive", url="https://example.com"))
    page = add(db, CustomPage(group_id=group.id, title="Picnic", slug="picnic", position=0))
    dishes = {"title": "", "items": [{"id": "pie", "text": "Pie", "limit": None}]}
    block = add(db, PageBlock(page_id=page.id, type="signup", position=0, config=dishes))
    for user in (member, guest):
        add(db, BlockResponse(block_id=block.id, item_id="pie", user_id=user.id, value={}))

    piece = add(db, Piece(title=f"{name} piece", owner_type=OwnerType.group, owner_id=group.id, slug="piece"))
    version = add(
        db,
        PieceVersion(
            piece_id=piece.id,
            source=VersionSource.original,
            created_by=admin.id,
            file_path=version_file,
            pdf_file_path=pdf_file,
        ),
    )
    add(db, Distribution(piece_version_id=version.id, group_id=group.id))
    annotation = add(db, Annotation(user_id=member.id, piece_id=piece.id, position="1", content="breathe"))
    add(db, AnnotationShare(annotation_id=annotation.id, shared_with_user_id=admin.id))
    add(db, PieceMarkupMark(user_id=member.id, piece_id=piece.id, page_number=1, kind="text", color="#000", text="p"))
    job = add(db, OmrJob(user_id=admin.id, piece_id=piece.id, source_file_path=scan_file))

    set_list = add(db, SetList(group_id=group.id, name="Concert", created_by=admin.id))
    add(db, SetListItem(set_list_id=set_list.id, piece_id=piece.id, position=0))
    add(db, Homework(group_id=group.id, piece_id=piece.id, title="HW", range="1-4", created_by=admin.id))
    note = add(db, WeeklyNote(group_id=group.id, title="Week 1", note_date=NOW, created_by=admin.id))
    add(db, PieceRehearsalNote(group_id=group.id, piece_id=piece.id, body="b", source_weekly_note_id=note.id))

    schedule = add(db, ResponsibilitySchedule(group_id=group.id, name="Snacks", created_by=admin.id))
    role = add(db, ResponsibilityRole(schedule_id=schedule.id, name="Cook"))
    date = add(db, ResponsibilityDate(date=NOW))
    add(db, ResponsibilityDateSchedule(date_id=date.id, schedule_id=schedule.id))
    add(db, ResponsibilitySignup(date_id=date.id, role_id=role.id, user_id=guest.id))
    add(db, ResponsibilitySignup(date_id=date.id, role_id=role.id, guest_name="A parent"))

    team = add(db, Team(group_id=group.id, name="Outreach"))
    team_role = add(db, TeamRole(team_id=team.id, name="Lead"))
    add(db, TeamSignup(role_id=team_role.id, user_id=guest.id))

    standing = add(db, CarpoolEvent(group_id=group.id, title="Rehearsals", is_standing=True))
    dated = add(db, CarpoolEvent(group_id=group.id, title="Concert", starts_at=NOW, destination_label="Hall"))
    for event in (standing, dated):
        ride = add(db, _post(event, member, CarpoolPostKind.driver))
        ask = add(db, _post(event, guest, CarpoolPostKind.rider))
        add(db, CarpoolSeatClaim(driver_post_id=ride.id, user_id=guest.id, display_name=guest.name))
        add(db, CarpoolRiderInterest(rider_post_id=ask.id, user_id=member.id, display_name=member.name))
    db.commit()
    return {"group": group, "piece": piece, "version": version, "job": job, "note": note, "set_list": set_list}


def _post(event, user, kind):
    return CarpoolPost(event_id=event.id, user_id=user.id, display_name=user.name, kind=kind, origin_label="Town")


def snapshot(db):
    """Every row of every table, as comparable tuples."""
    return {
        table.name: {tuple(map(repr, row)) for row in db.execute(select(table))}
        for table in Base.metadata.sorted_tables
    }
