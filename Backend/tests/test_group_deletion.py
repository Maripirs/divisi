"""`POST /admin/groups/{id}/delete`: nothing of the group is left, in any
table or in storage, and everything else is byte for byte what it was.

Foreign keys are switched on (SQLite ignores them otherwise), so a wrong
delete order fails here the way it would on Postgres."""

from pathlib import Path

import pytest
from sqlalchemy import text

from app.core.config import get_settings
from app.core.security import create_access_token
from app.db.models import (
    Annotation,
    GroupMembership,
    Homework,
    OwnerType,
    Piece,
    PieceRehearsalNote,
    PieceVersion,
    SetListItem,
    User,
    VersionSource,
)
from app.db.session import Base
from app.services import group_deletion
from app.services.group_deletion import GROUP_ROWS
from app.storage.files import save_file
from tests.group_helpers import add, make_user, populate_group, snapshot

# Tables a group's deletion has no business in. Anything else must gain a
# row from `populate_group`, so a new table can't be forgotten there.
NOT_GROUP_TABLES = {
    "users",
    "password_reset_tokens",
    "oauth_accounts",
    "omr_worker_usage",
    "group_requests",
}


@pytest.fixture()
def owner(client, db_session):
    db_session.execute(text("PRAGMA foreign_keys=ON"))
    user = make_user(db_session, "Owner", is_superadmin=True)
    db_session.commit()
    token = create_access_token(subject=user.id, password_changed_at=user.password_changed_at)
    return {"Authorization": f"Bearer {token}"}


def _delete(client, owner, group_id, name):
    return client.post(f"/admin/groups/{group_id}/delete", json={"confirm_group_name": name}, headers=owner)


def _people(db):
    return make_user(db, "Admin"), make_user(db, "Member"), make_user(db, "Guest", anonymous=True)


def test_every_fk_to_groups_is_handled():
    found = {
        table.name
        for table in Base.metadata.sorted_tables
        for column in table.columns
        for fk in column.foreign_keys
        if fk.target_fullname == "groups.id"
    }
    handled = {model.__tablename__ for model in GROUP_ROWS}
    assert found == handled, "teach app.services.group_deletion about the difference"


def test_deletes_every_row_of_the_group_and_nothing_else(client, db_session, owner):
    db = db_session
    kept = populate_group(db, "Kept", *_people(db))
    admin, member, guest = _people(db)
    # A singer in both groups: only their half in the doomed one goes.
    shared = db.get(User, db.query(GroupMembership.user_id).filter_by(group_id=kept["group"].id).first()[0])
    db.commit()
    before = snapshot(db)

    doomed = populate_group(db, "Doomed", admin, member, guest)
    add(db, GroupMembership(group_id=doomed["group"].id, user_id=shared.id))
    db.commit()
    populated = snapshot(db)
    empty = {name for name in before if populated[name] == before[name]} - NOT_GROUP_TABLES
    assert not empty, f"populate_group adds nothing to {empty}"

    guest_id = guest.id
    assert _delete(client, owner, doomed["group"].id, "Doomed").status_code == 204

    db.expire_all()
    after = snapshot(db)
    # The doomed group's guest belonged nowhere else, so that row goes too.
    before["users"] = {row for row in before["users"] if repr(guest_id) not in row}
    assert after == before


def test_a_name_that_does_not_match_exactly_deletes_nothing(client, db_session, owner):
    seeded = populate_group(db_session, "Choir", *_people(db_session))
    before = snapshot(db_session)
    for wrong in ("choir", "Choir ", ""):
        assert _delete(client, owner, seeded["group"].id, wrong).status_code == 400
    assert client.post(f"/admin/groups/{seeded['group'].id}/delete", json={}, headers=owner).status_code == 422
    assert snapshot(db_session) == before


def test_other_groups_content_pointing_at_the_deleted_group_survives(client, db_session, owner):
    db = db_session
    people = _people(db)
    doomed, kept = populate_group(db, "Doomed", *people), populate_group(db, "Kept", *people)
    homework = add(db, Homework(group_id=kept["group"].id, piece_id=doomed["piece"].id, title="x", range="1"))
    note = add(
        db,
        PieceRehearsalNote(
            group_id=kept["group"].id, piece_id=kept["piece"].id, source_weekly_note_id=doomed["note"].id
        ),
    )
    item = add(db, SetListItem(set_list_id=kept["set_list"].id, piece_id=doomed["piece"].id, position=1))
    db.commit()
    homework_id, note_id, item_id = homework.id, note.id, item.id

    assert _delete(client, owner, doomed["group"].id, "Doomed").status_code == 204
    db.expire_all()
    assert db.get(Homework, homework_id).piece_id is None
    assert db.get(PieceRehearsalNote, note_id).source_weekly_note_id is None
    assert db.get(SetListItem, item_id) is None


def test_a_guest_with_ties_elsewhere_survives(client, db_session, owner):
    db = db_session
    admin, member, both_groups = _people(db)
    doomed = populate_group(db, "Doomed", admin, member, both_groups)
    populate_group(db, "Kept", admin, member, both_groups)
    # No membership anywhere else, but real work on another group's piece.
    active = make_user(db, "Active", anonymous=True)
    idle = make_user(db, "Idle", anonymous=True)
    for user in (active, idle):
        add(db, GroupMembership(group_id=doomed["group"].id, user_id=user.id, is_guest=True))
    other_piece = db.query(Piece).filter(Piece.title == "Kept piece").one()
    add(db, Annotation(user_id=active.id, piece_id=other_piece.id, position="1", content="x"))
    db.commit()
    ids = {u.name: u.id for u in (admin, member, both_groups, active, idle)}

    assert _delete(client, owner, doomed["group"].id, "Doomed").status_code == 204
    db.expire_all()
    left = {name for name, user_id in ids.items() if db.get(User, user_id) is not None}
    assert left == {"Admin", "Member", "Guest", "Active"}


def test_stored_files_go_unless_something_else_still_uses_them(client, db_session, owner, tmp_path, monkeypatch):
    db = db_session
    storage = Path(get_settings().storage_dir)
    fixtures = tmp_path / "fixtures"
    fixtures.mkdir()
    (fixtures / "demo.pdf").write_bytes(b"demo")
    monkeypatch.setattr(get_settings(), "fixtures_dir", str(fixtures))

    own, shared, scan, shared_scan = (save_file(b"x", s) for s in (".mid", ".pdf", ".pdf", ".pdf"))
    people = _people(db)
    doomed = populate_group(db, "Doomed", *people, version_file=own, pdf_file=shared, scan_file=scan)
    for path in ("fixtures/demo.pdf", shared_scan):
        add(
            db,
            PieceVersion(piece_id=doomed["piece"].id, source=VersionSource.modification, pdf_file_path=path),
        )
    populate_group(db, "Kept", *people, pdf_file=shared, scan_file=shared_scan)
    renders = storage / "renders" / doomed["version"].id
    job_output = storage / "omr_jobs" / doomed["job"].id
    for folder in (renders, job_output):
        folder.mkdir(parents=True)
        (folder / "out").write_bytes(b"x")

    assert _delete(client, owner, doomed["group"].id, "Doomed").status_code == 204
    assert [(storage / p).exists() for p in (own, scan, shared, shared_scan)] == [False, False, True, True]
    assert (fixtures / "demo.pdf").exists()
    assert not renders.exists() and not job_output.exists()


def test_a_failure_halfway_changes_nothing(client, db_session, owner, monkeypatch):
    db = db_session
    music = save_file(b"x", ".mid")
    seeded = populate_group(db, "Choir", *_people(db), version_file=music)
    before = snapshot(db)

    def boom(*args):
        raise RuntimeError("boom")

    # The last step, after every group row has already been deleted.
    monkeypatch.setattr(group_deletion, "delete_user_and_owned_data", boom)
    with pytest.raises(RuntimeError):
        _delete(client, owner, seeded["group"].id, "Choir")
    db.expire_all()
    assert snapshot(db) == before
    assert (Path(get_settings().storage_dir) / music).exists()


def test_deleting_one_piece_keeps_a_file_another_version_uses(client, db_session):
    """The same reclaim step behind `DELETE /library/pieces/{id}`, rehearsal
    notes included (a real FK that route used to miss)."""
    db = db_session
    db.execute(text("PRAGMA foreign_keys=ON"))
    people = _people(db)
    shared = save_file(b"x", ".pdf")
    seeded = populate_group(db, "Choir", *people, pdf_file=shared)
    other = add(db, Piece(title="Other", owner_type=OwnerType.group, owner_id=seeded["group"].id))
    add(db, PieceVersion(piece_id=other.id, source=VersionSource.original, pdf_file_path=shared))
    db.commit()
    token = create_access_token(subject=people[0].id, password_changed_at=people[0].password_changed_at)

    res = client.delete(f"/library/pieces/{seeded['piece'].id}", headers={"Authorization": f"Bearer {token}"})
    assert res.status_code == 204
    assert (Path(get_settings().storage_dir) / shared).exists()
