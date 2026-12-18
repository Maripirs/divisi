"""The "Start new season" reset: `POST /groups/{id}/season-reset` (`app/services/season.py`)."""

from datetime import datetime, timezone

import pytest

from app.core import rate_limit
from app.db.models import (
    CarpoolEvent,
    CarpoolPost,
    CarpoolPostKind,
    CarpoolRiderInterest,
    CarpoolSeatClaim,
    Homework,
    OwnerType,
    Piece,
    PieceRehearsalNote,
    ResponsibilityDate,
    ResponsibilityDateSchedule,
    ResponsibilityRole,
    ResponsibilitySchedule,
    ResponsibilitySignup,
    Team,
    TeamRole,
    TeamSignup,
    User,
    WeeklyNote,
)

ALL_DELETE = {
    "homework": True,
    "carpool": True,
    "weekly_notes": True,
    "responsibilities": True,
    "team_signups": True,
}


@pytest.fixture(autouse=True)
def _reset_rate_limit():
    rate_limit._hits.clear()
    yield
    rate_limit._hits.clear()


def _register_and_login(client, email, name="Name", password="hunter22"):
    client.post("/auth/register", json={"email": email, "name": name, "password": password})
    login = client.post("/auth/login", json={"email": email, "password": password})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _seed_group(db, group_id, user_id):
    """One of everything a season reset touches, all hanging off `group_id`."""
    now = datetime.now(timezone.utc)
    db.add(Homework(group_id=group_id, title="Learn mm. 1-20", range="mm. 1-20"))
    note = WeeklyNote(group_id=group_id, title="Week 1", note_date=now)
    db.add(note)

    piece = Piece(title="Requiem", owner_type=OwnerType.group, owner_id=group_id)
    db.add(piece)
    db.flush()
    # A rehearsal note promoted from the weekly note: must survive the reset.
    db.add(
        PieceRehearsalNote(
            group_id=group_id, piece_id=piece.id, kind="other", title="Promoted", source_weekly_note_id=note.id
        )
    )

    standing = CarpoolEvent(group_id=group_id, title="Regular rehearsals", is_standing=True)
    dated = CarpoolEvent(group_id=group_id, title="Concert", starts_at=now, destination_label="Hall")
    db.add_all([standing, dated])
    db.flush()
    for event in (standing, dated):
        driver = CarpoolPost(
            event_id=event.id, user_id=user_id, display_name="D", kind=CarpoolPostKind.driver, origin_label="A",
            seats_total=2,
        )
        rider = CarpoolPost(
            event_id=event.id, user_id=user_id, display_name="R", kind=CarpoolPostKind.rider, origin_label="B"
        )
        db.add_all([driver, rider])
        db.flush()
        db.add(CarpoolSeatClaim(driver_post_id=driver.id, user_id=user_id, display_name="R"))
        db.add(CarpoolRiderInterest(rider_post_id=rider.id, user_id=user_id, display_name="D"))

    schedule = ResponsibilitySchedule(group_id=group_id, name="Cantors")
    db.add(schedule)
    db.flush()
    role = ResponsibilityRole(schedule_id=schedule.id, name="Cantor")
    date = ResponsibilityDate(date=now)
    db.add_all([role, date])
    db.flush()
    db.add(ResponsibilityDateSchedule(date_id=date.id, schedule_id=schedule.id))
    db.add(ResponsibilitySignup(date_id=date.id, role_id=role.id, user_id=user_id))

    team = Team(group_id=group_id, name="Publicity")
    db.add(team)
    db.flush()
    team_role = TeamRole(team_id=team.id, name="Posters")
    db.add(team_role)
    db.flush()
    db.add(TeamSignup(role_id=team_role.id, user_id=user_id))
    db.commit()
    return piece.id


def _counts(db, group_id):
    schedule_ids = [s.id for s in db.query(ResponsibilitySchedule).filter_by(group_id=group_id)]
    date_ids = [
        link.date_id for link in db.query(ResponsibilityDateSchedule).filter(
            ResponsibilityDateSchedule.schedule_id.in_(schedule_ids)
        )
    ]
    team_ids = [t.id for t in db.query(Team).filter_by(group_id=group_id)]
    team_role_ids = [r.id for r in db.query(TeamRole).filter(TeamRole.team_id.in_(team_ids))]
    event_ids = [e.id for e in db.query(CarpoolEvent).filter_by(group_id=group_id)]
    post_ids = [p.id for p in db.query(CarpoolPost).filter(CarpoolPost.event_id.in_(event_ids))]
    return {
        "homework": db.query(Homework).filter_by(group_id=group_id).count(),
        "weekly_notes": db.query(WeeklyNote).filter_by(group_id=group_id).count(),
        "events": len(event_ids),
        "standing": db.query(CarpoolEvent).filter_by(group_id=group_id, is_standing=True).count(),
        "posts": len(post_ids),
        "claims": db.query(CarpoolSeatClaim).filter(CarpoolSeatClaim.driver_post_id.in_(post_ids)).count(),
        "interests": db.query(CarpoolRiderInterest).filter(CarpoolRiderInterest.rider_post_id.in_(post_ids)).count(),
        "schedules": len(schedule_ids),
        "roles": db.query(ResponsibilityRole).filter(ResponsibilityRole.schedule_id.in_(schedule_ids)).count(),
        "dates": len(date_ids),
        "signups": db.query(ResponsibilitySignup).filter(ResponsibilitySignup.date_id.in_(date_ids)).count(),
        "teams": len(team_ids),
        "team_roles": len(team_role_ids),
        "team_signups": db.query(TeamSignup).filter(TeamSignup.role_id.in_(team_role_ids)).count(),
        "rehearsal_notes": db.query(PieceRehearsalNote).filter_by(group_id=group_id).count(),
        "archived": db.query(Piece)
        .filter(Piece.owner_id == group_id, Piece.archived_at.isnot(None))
        .count(),
    }


SEEDED = {
    "homework": 1, "weekly_notes": 1, "events": 2, "standing": 1, "posts": 4, "claims": 2, "interests": 2,
    "schedules": 1, "roles": 1, "dates": 1, "signups": 1, "teams": 1, "team_roles": 1, "team_signups": 1,
    "rehearsal_notes": 1, "archived": 0,
}


@pytest.fixture()
def two_groups(client, db_session):
    admin = _register_and_login(client, "season-admin@example.com")
    member = _register_and_login(client, "season-member@example.com")
    group = client.post("/groups", json={"name": "SFCC"}, headers=admin).json()
    other = client.post("/groups", json={"name": "Other"}, headers=admin).json()
    client.post(f"/groups/{group['id']}/members", json={"email": "season-member@example.com"}, headers=admin)
    user_id = db_session.query(User).filter_by(email="season-admin@example.com").one().id
    _seed_group(db_session, group["id"], user_id)
    _seed_group(db_session, other["id"], user_id)
    return admin, member, group, other


def test_full_reset_deletes_everything_selected_and_keeps_structure(client, db_session, two_groups):
    admin, _member, group, other = two_groups

    resp = client.post(
        f"/groups/{group['id']}/season-reset",
        json={"confirm_group_name": "SFCC", **ALL_DELETE, "archive_pieces": True},
        headers=admin,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "homework": 1,
        "carpool": {"events": 1, "posts": 4, "seat_claims": 2, "rider_interests": 2},
        "weekly_notes": 1,
        "responsibilities": {"dates": 1, "signups": 1},
        "team_signups": 1,
        "archived_pieces": 1,
    }

    db_session.expire_all()
    assert _counts(db_session, group["id"]) == {
        "homework": 0, "weekly_notes": 0, "events": 1, "standing": 1, "posts": 0, "claims": 0, "interests": 0,
        "schedules": 1, "roles": 1, "dates": 0, "signups": 0, "teams": 1, "team_roles": 1, "team_signups": 0,
        "rehearsal_notes": 1, "archived": 1,
    }
    # The promoted rehearsal note survives with its dangling breadcrumb nulled.
    assert db_session.query(PieceRehearsalNote).filter_by(group_id=group["id"]).one().source_weekly_note_id is None
    # The other group is untouched.
    assert _counts(db_session, other["id"]) == SEEDED


def test_reset_only_touches_selected_categories(client, db_session, two_groups):
    admin, _member, group, _other = two_groups

    resp = client.post(
        f"/groups/{group['id']}/season-reset",
        json={"confirm_group_name": "SFCC", "homework": True, "team_signups": True},
        headers=admin,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["homework"] == 1 and body["team_signups"] == 1
    assert body["carpool"] is None and body["weekly_notes"] is None
    assert body["responsibilities"] is None and body["archived_pieces"] is None

    db_session.expire_all()
    assert _counts(db_session, group["id"]) == {**SEEDED, "homework": 0, "team_signups": 0}


def test_wrong_confirm_name_is_400_and_deletes_nothing(client, db_session, two_groups):
    admin, _member, group, _other = two_groups
    resp = client.post(
        f"/groups/{group['id']}/season-reset",
        json={"confirm_group_name": "sfcc", **ALL_DELETE},
        headers=admin,
    )
    assert resp.status_code == 400
    db_session.expire_all()
    assert _counts(db_session, group["id"]) == SEEDED


def test_non_admin_is_403(client, db_session, two_groups):
    _admin, member, group, _other = two_groups
    outsider = _register_and_login(client, "season-outsider@example.com")
    for headers in (member, outsider):
        resp = client.post(
            f"/groups/{group['id']}/season-reset",
            json={"confirm_group_name": "SFCC", **ALL_DELETE},
            headers=headers,
        )
        assert resp.status_code == 403
    db_session.expire_all()
    assert _counts(db_session, group["id"]) == SEEDED
