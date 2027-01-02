from datetime import datetime, timedelta, timezone

import pytest

from app.core.config import get_settings
from app.db.models import User
from scripts.seed_demo import seed_about, seed_homework, seed_page_settings, seed_responsibilities, seed_weekly_notes
from tests.test_groups import _register_and_login

NOW = datetime.now(timezone.utc)
# Different weekdays, and long past.
STORED = ["2026-09-21T22:46:09+00:00", "2026-09-25T22:46:09+00:00", "2026-09-29T22:46:09+00:00"]


def _dt(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


class Api:
    """Stands in for the seed script's HTTP client."""

    def __init__(self, client, headers):
        self.client, self.headers = client, headers

    def get(self, path):
        return self.client.get(path, headers=self.headers).json()

    def _write(self, method, path, *, ok_statuses=(200, 201), json, tolerated_conflict_markers=(), dry_result=None):
        response = self.client.request(method, path, json=json, headers=self.headers)
        if response.status_code == 409 and tolerated_conflict_markers:
            return None
        assert response.status_code in ok_statuses, response.text
        return response.json()


@pytest.fixture()
def group(client):
    headers = _register_and_login(client, "demo-dates@example.com")
    group = client.post("/groups", json={"name": "Demo"}, headers=headers).json()
    return group, Api(client, headers)


def _add_stale_rows(group, api):
    for stored in STORED:
        api._write(
            "POST", f"/groups/{group['id']}/homework", json={"title": stored, "range": "all", "due_date": stored}
        )
        api._write(
            "POST", f"/groups/{group['id']}/weekly-notes", json={"title": stored, "body": "", "note_date": stored}
        )
    api._write("POST", f"/groups/{group['id']}/homework", json={"title": "undated", "range": "all"})


def test_demo_dates_stay_current_for_members_and_guests(client, group, monkeypatch):
    group, api = group
    monkeypatch.setattr(get_settings(), "demo_join_code", group["join_code"])
    seed_page_settings(api, group["id"])
    _add_stale_rows(group, api)

    homework = api.get(f"/groups/{group['id']}/homework")
    assert homework[-1]["title"] == "undated" and homework[-1]["due_date"] is None
    for i, row in enumerate(homework[:-1]):
        due = _dt(row["due_date"])
        assert NOW + timedelta(days=1, weeks=i) <= due < NOW + timedelta(days=2, weeks=i + 1)
        assert row["title"] == STORED[i]
        assert due.weekday() == _dt(STORED[i]).weekday()

    notes = api.get(f"/groups/{group['id']}/weekly-notes")
    assert [(NOW.date() - _dt(n["note_date"]).date()).days for n in notes] == [7, 14, 21]
    assert notes[0]["title"] == STORED[-1]

    assert client.get(f"/guest/{group['join_code']}/homework").json() == homework
    assert client.get(f"/guest/{group['join_code']}/weekly-notes").json() == notes


def test_other_groups_keep_their_dates(client, group, monkeypatch):
    group, api = group
    _add_stale_rows(group, api)
    for code in ("", "SOMEDEMO"):
        monkeypatch.setattr(get_settings(), "demo_join_code", code)
        due = [row["due_date"] for row in api.get(f"/groups/{group['id']}/homework")]
        assert [_dt(d) for d in due[:-1]] == [_dt(d) for d in STORED]
        noted = [row["note_date"] for row in api.get(f"/groups/{group['id']}/weekly-notes")]
        assert [_dt(d) for d in noted] == [_dt(d) for d in reversed(STORED)]


def test_seed_fills_the_demo_once(client, group, monkeypatch):
    group, api = group
    monkeypatch.setattr(get_settings(), "demo_join_code", group["join_code"])
    seed_page_settings(api, group["id"])
    for _ in range(2):
        seed_homework(api, group["id"], {})
        seed_weekly_notes(api, group["id"])
        seed_responsibilities(api, group["id"])
        seed_about(api, api.get("/groups")[0])

    guest = f"/guest/{group['join_code']}"
    assert len(client.get(f"{guest}/homework").json()) == 3
    notes = client.get(f"{guest}/weekly-notes").json()
    assert [(NOW.date() - _dt(n["note_date"]).date()).days for n in notes] == [7, 14]
    about = client.get(f"{guest}/about").json()
    assert about["description"] and about["rehearsal_weekday"] == 2
    assert len(client.get(f"{guest}/resources").json()) == 2
    dates = client.get(f"{guest}/responsibilities/dates").json()
    assert len(dates) == 3
    assert dates == [d | {"date": m["date"]} for d, m in zip(dates, api.get(f"/groups/{group['id']}/responsibilities/dates"))]
    assert all(_dt(d["date"]) > NOW and _dt(d["date"]).weekday() == 3 for d in dates)


def test_demo_signups_are_refused_and_leave_nothing_behind(client, group, monkeypatch, db_session):
    group, api = group
    monkeypatch.setattr(get_settings(), "demo_join_code", group["join_code"])
    seed_page_settings(api, group["id"])
    seed_responsibilities(api, group["id"])
    dates_url = f"/guest/{group['join_code']}/responsibilities/dates"
    date = client.get(dates_url).json()[0]
    role = date["schedules"][0]["roles"][0]
    url, people = f"/responsibilities/dates/{date['id']}/signups", db_session.query(User).count()
    body = {"role_id": role["role_id"], "local_id": "a-visitor", "display_name": "Visitor"}

    refused = client.post(url, json=body)
    assert refused.status_code == 403
    assert "divisi_participant" not in refused.cookies
    assert db_session.query(User).count() == people
    assert client.get(dates_url).json()[0] == date

    monkeypatch.setattr(get_settings(), "demo_join_code", "SOMEDEMO")
    assert client.post(url, json=body).status_code == 201
