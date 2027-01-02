from app.db.models import GroupPage
from scripts.seed_demo import DEMO_PAGES, GUEST_VISIBLE_PAGES, OFF_PAGES, seed_page_settings


def _register_and_login(client, email, name="Name", password="hunter22"):
    client.post("/auth/register", json={"email": email, "name": name, "password": password})
    login = client.post("/auth/login", json={"email": email, "password": password})
    token = login.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_create_group_makes_creator_admin(client):
    headers = _register_and_login(client, "admin@example.com")
    create = client.post("/groups", json={"name": "Chamber Choir"}, headers=headers)
    assert create.status_code == 201
    body = create.json()
    assert body["name"] == "Chamber Choir"
    assert body["role"] == "admin"

    mine = client.get("/groups", headers=headers)
    assert mine.status_code == 200
    assert [g["role"] for g in mine.json()] == ["admin"]


def test_admin_can_add_and_list_members(client):
    admin_headers = _register_and_login(client, "admin2@example.com")
    _register_and_login(client, "member@example.com", name="Member")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    add = client.post(
        "/groups/" + group_id + "/members",
        json={"email": "member@example.com"},
        headers=admin_headers,
    )
    assert add.status_code == 201
    assert add.json()["role"] == "member"

    members = client.get("/groups/" + group_id + "/members", headers=admin_headers)
    assert members.status_code == 200
    emails = {m["email"] for m in members.json()}
    assert emails == {"admin2@example.com", "member@example.com"}


def test_non_admin_cannot_add_members(client):
    admin_headers = _register_and_login(client, "admin3@example.com")
    member_headers = _register_and_login(client, "member3@example.com")
    _register_and_login(client, "outsider@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post(
        "/groups/" + group_id + "/members",
        json={"email": "member3@example.com"},
        headers=admin_headers,
    )

    forbidden = client.post(
        "/groups/" + group_id + "/members",
        json={"email": "outsider@example.com"},
        headers=member_headers,
    )
    assert forbidden.status_code == 403


def test_non_member_cannot_list_members(client):
    admin_headers = _register_and_login(client, "admin4@example.com")
    outsider_headers = _register_and_login(client, "outsider4@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    forbidden = client.get("/groups/" + group_id + "/members", headers=outsider_headers)
    assert forbidden.status_code == 403


def test_admin_can_remove_member(client):
    admin_headers = _register_and_login(client, "admin5@example.com")
    _register_and_login(client, "member5@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post(
        "/groups/" + group_id + "/members",
        json={"email": "member5@example.com"},
        headers=admin_headers,
    )
    members = client.get("/groups/" + group_id + "/members", headers=admin_headers).json()
    member_id = next(m["user_id"] for m in members if m["email"] == "member5@example.com")

    remove = client.delete("/groups/" + group_id + "/members/" + member_id, headers=admin_headers)
    assert remove.status_code == 204
    remaining = client.get("/groups/" + group_id + "/members", headers=admin_headers).json()
    assert {m["email"] for m in remaining} == {"admin5@example.com"}


def test_cannot_remove_last_admin(client):
    admin_headers = _register_and_login(client, "admin6@example.com")
    group = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()
    admin_id = group["id"]
    members = client.get("/groups/" + admin_id + "/members", headers=admin_headers).json()
    admin_user_id = members[0]["user_id"]

    remove = client.delete("/groups/" + admin_id + "/members/" + admin_user_id, headers=admin_headers)
    assert remove.status_code == 409


def test_add_member_requires_existing_user(client):
    admin_headers = _register_and_login(client, "admin7@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    missing = client.post(
        "/groups/" + group_id + "/members",
        json={"email": "nobody@example.com"},
        headers=admin_headers,
    )
    assert missing.status_code == 404


def test_group_created_with_no_guest_password_by_default(client):
    admin_headers = _register_and_login(client, "admin8@example.com")
    group = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()
    assert group["has_guest_password"] is False


def test_group_can_be_created_with_a_guest_password(client):
    admin_headers = _register_and_login(client, "admin9@example.com")
    group = client.post(
        "/groups", json={"name": "G", "guest_password": "letmein"}, headers=admin_headers
    ).json()
    assert group["has_guest_password"] is True


def test_admin_can_update_guest_settings(client):
    admin_headers = _register_and_login(client, "admin10@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    updated = client.put(
        "/groups/" + group_id + "/guest-settings",
        json={"guest_password": "s3cret"},
        headers=admin_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["has_guest_password"] is True

    cleared = client.put(
        "/groups/" + group_id + "/guest-settings",
        json={"guest_password": None},
        headers=admin_headers,
    )
    assert cleared.json()["has_guest_password"] is False


def test_non_admin_cannot_update_guest_settings(client):
    admin_headers = _register_and_login(client, "admin11@example.com")
    member_headers = _register_and_login(client, "member11@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post("/groups/" + group_id + "/members", json={"email": "member11@example.com"}, headers=admin_headers)

    forbidden = client.put(
        "/groups/" + group_id + "/guest-settings",
        json={"guest_password": "hack"},
        headers=member_headers,
    )
    assert forbidden.status_code == 403


def test_group_created_with_default_page_settings(client):
    admin_headers = _register_and_login(client, "pg-admin1@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    settings = client.get("/groups/" + group_id + "/page-settings", headers=admin_headers)
    assert settings.status_code == 200
    by_page = {row["page"]: row for row in settings.json()}
    assert set(by_page) == {
        "homework",
        "tracks",
        "members",
        "about",
        "responsibilities",
        "weekly_notes",
        "carpool",
        "teams",
    }
    assert {page for page, row in by_page.items() if row["enabled"]} == {"homework", "tracks", "members", "about"}
    for page, row in by_page.items():
        expected_audience = "everyone" if page == "tracks" else "members"
        assert row["audience"] == expected_audience


def test_non_admin_cannot_read_or_write_page_settings(client):
    admin_headers = _register_and_login(client, "pg-admin2@example.com")
    member_headers = _register_and_login(client, "pg-member2@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post("/groups/" + group_id + "/members", json={"email": "pg-member2@example.com"}, headers=admin_headers)

    assert client.get("/groups/" + group_id + "/page-settings", headers=member_headers).status_code == 403
    forbidden = client.put(
        "/groups/" + group_id + "/page-settings",
        json={"pages": [{"page": "homework", "enabled": False, "audience": "members"}]},
        headers=member_headers,
    )
    assert forbidden.status_code == 403


def test_admin_can_toggle_page_settings(client):
    admin_headers = _register_and_login(client, "pg-admin3@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    updated = client.put(
        "/groups/" + group_id + "/page-settings",
        json={"pages": [{"page": "homework", "enabled": True, "audience": "everyone"}]},
        headers=admin_headers,
    )
    assert updated.status_code == 200
    by_page = {row["page"]: row for row in updated.json()}
    assert by_page["homework"]["audience"] == "everyone"
    # Untouched pages keep their prior settings.
    assert by_page["tracks"]["audience"] == "everyone"
    assert by_page["members"]["enabled"] is True

    disabled = client.put(
        "/groups/" + group_id + "/page-settings",
        json={"pages": [{"page": "tracks", "enabled": False, "audience": "everyone"}]},
        headers=admin_headers,
    ).json()
    assert {row["page"]: row["enabled"] for row in disabled}["tracks"] is False


def test_page_setting_update_changes_only_the_fields_sent(client):
    admin_headers = _register_and_login(client, "pg-partial@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    url = f"/groups/{group_id}/page-settings"

    def put(**page):
        rows = client.put(url, json={"pages": [page]}, headers=admin_headers).json()
        row = next(r for r in rows if r["page"] == page["page"])
        return row["enabled"], row["audience"]

    # An audience-only save leaves the page on or off as it was...
    assert put(page="homework", audience="everyone") == (True, "everyone")
    assert put(page="carpool", audience="everyone") == (False, "everyone")
    # ...and turning a page off and on keeps its audience.
    assert put(page="homework", enabled=False) == (False, "everyone")
    assert put(page="homework", enabled=True) == (True, "everyone")


def test_page_turned_off_and_on_again_keeps_its_content(client):
    admin_headers = _register_and_login(client, "pg-keep@example.com")
    member_headers = _register_and_login(client, "pg-keep-member@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post(f"/groups/{group_id}/members", json={"email": "pg-keep-member@example.com"}, headers=admin_headers)
    notes_url = f"/groups/{group_id}/weekly-notes"

    def set_enabled(enabled):
        res = client.put(
            f"/groups/{group_id}/page-settings",
            json={"pages": [{"page": "weekly_notes", "enabled": enabled}]},
            headers=admin_headers,
        )
        assert res.status_code == 200

    # Off in a new group, until an admin adds it.
    assert client.get(notes_url, headers=member_headers).status_code == 403
    set_enabled(True)
    created = client.post(
        notes_url, json={"title": "Week 1", "note_date": "2026-09-01T00:00:00Z"}, headers=admin_headers
    )
    assert created.status_code == 201
    before = client.get(notes_url, headers=member_headers).json()
    assert [note["id"] for note in before] == [created.json()["id"]]

    set_enabled(False)
    assert client.get(notes_url, headers=member_headers).status_code == 403
    set_enabled(True)
    assert client.get(notes_url, headers=member_headers).json() == before


def test_demo_group_page_settings(client):
    admin_headers = _register_and_login(client, "pg-demo@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    class Api:
        def _write(self, method, path, *, ok_statuses, dry_result, json):
            response = client.request(method, path, json=json, headers=admin_headers)
            assert response.status_code in ok_statuses

    seed_page_settings(Api(), group_id)
    rows = client.get(f"/groups/{group_id}/page-settings", headers=admin_headers).json()
    assert {*DEMO_PAGES, *OFF_PAGES} == {page.value for page in GroupPage}
    assert {row["page"] for row in rows if row["enabled"]} == set(DEMO_PAGES)
    assert {row["page"] for row in rows if row["audience"] == "everyone"} == {"tracks", *GUEST_VISIBLE_PAGES}


def test_disabled_members_page_blocks_members_but_not_admin(client):
    admin_headers = _register_and_login(client, "pg-admin4@example.com")
    member_headers = _register_and_login(client, "pg-member4@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post("/groups/" + group_id + "/members", json={"email": "pg-member4@example.com"}, headers=admin_headers)

    client.put(
        "/groups/" + group_id + "/page-settings",
        json={"pages": [{"page": "members", "enabled": False, "audience": "members"}]},
        headers=admin_headers,
    )

    assert client.get("/groups/" + group_id + "/members", headers=member_headers).status_code == 403
    # Admins always see it regardless of the page's own settings.
    assert client.get("/groups/" + group_id + "/members", headers=admin_headers).status_code == 200


def test_rehearsal_schedule_set_read_and_clear(client):
    admin_headers = _register_and_login(client, "rehearsal-admin@example.com")
    created = client.post("/groups", json={"name": "Rehearsal Choir"}, headers=admin_headers).json()
    group_id = created["id"]
    assert created["rehearsal_weekday"] is None
    assert created["rehearsal_time"] is None

    set_res = client.put(
        f"/groups/{group_id}/rehearsal-schedule",
        json={"rehearsal_weekday": 2, "rehearsal_time": "19:00"},
        headers=admin_headers,
    )
    assert set_res.status_code == 200
    assert set_res.json()["rehearsal_weekday"] == 2
    assert set_res.json()["rehearsal_time"] == "19:00"

    listed = client.get("/groups", headers=admin_headers).json()
    entry = next(g for g in listed if g["id"] == group_id)
    assert entry["rehearsal_weekday"] == 2
    assert entry["rehearsal_time"] == "19:00"

    clear_res = client.put(
        f"/groups/{group_id}/rehearsal-schedule",
        json={"rehearsal_weekday": None, "rehearsal_time": None},
        headers=admin_headers,
    )
    assert clear_res.status_code == 200
    assert clear_res.json()["rehearsal_weekday"] is None
    assert clear_res.json()["rehearsal_time"] is None


def test_rehearsal_schedule_requires_both_fields_together(client):
    admin_headers = _register_and_login(client, "rehearsal-admin2@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    only_weekday = client.put(
        f"/groups/{group_id}/rehearsal-schedule",
        json={"rehearsal_weekday": 2, "rehearsal_time": None},
        headers=admin_headers,
    )
    assert only_weekday.status_code == 400

    only_time = client.put(
        f"/groups/{group_id}/rehearsal-schedule",
        json={"rehearsal_weekday": None, "rehearsal_time": "19:00"},
        headers=admin_headers,
    )
    assert only_time.status_code == 400


def test_rehearsal_schedule_validates_ranges(client):
    admin_headers = _register_and_login(client, "rehearsal-admin3@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    bad_weekday = client.put(
        f"/groups/{group_id}/rehearsal-schedule",
        json={"rehearsal_weekday": 7, "rehearsal_time": "19:00"},
        headers=admin_headers,
    )
    assert bad_weekday.status_code == 400

    bad_time = client.put(
        f"/groups/{group_id}/rehearsal-schedule",
        json={"rehearsal_weekday": 2, "rehearsal_time": "7pm"},
        headers=admin_headers,
    )
    assert bad_time.status_code == 400


def test_rehearsal_schedule_non_admin_forbidden(client):
    admin_headers = _register_and_login(client, "rehearsal-admin4@example.com")
    member_headers = _register_and_login(client, "rehearsal-member4@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post("/groups/" + group_id + "/members", json={"email": "rehearsal-member4@example.com"}, headers=admin_headers)

    res = client.put(
        f"/groups/{group_id}/rehearsal-schedule",
        json={"rehearsal_weekday": 2, "rehearsal_time": "19:00"},
        headers=member_headers,
    )
    assert res.status_code == 403


def test_admin_can_update_description(client):
    admin_headers = _register_and_login(client, "desc-admin1@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    updated = client.put(
        "/groups/" + group_id + "/description",
        json={"description": "A community choir for all voices."},
        headers=admin_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["description"] == "A community choir for all voices."

    replaced = client.put(
        "/groups/" + group_id + "/description",
        json={"description": "Rehearsals every Wednesday."},
        headers=admin_headers,
    )
    assert replaced.status_code == 200
    assert replaced.json()["description"] == "Rehearsals every Wednesday."


def test_non_admin_cannot_update_description(client):
    admin_headers = _register_and_login(client, "desc-admin2@example.com")
    member_headers = _register_and_login(client, "desc-member2@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post("/groups/" + group_id + "/members", json={"email": "desc-member2@example.com"}, headers=admin_headers)

    forbidden = client.put(
        "/groups/" + group_id + "/description",
        json={"description": "Hacked description"},
        headers=member_headers,
    )
    assert forbidden.status_code == 403


def test_admin_can_promote_and_demote_member_role(client):
    admin_headers = _register_and_login(client, "role-admin1@example.com")
    _register_and_login(client, "role-member1@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post("/groups/" + group_id + "/members", json={"email": "role-member1@example.com"}, headers=admin_headers)
    members = client.get("/groups/" + group_id + "/members", headers=admin_headers).json()
    member_id = next(m["user_id"] for m in members if m["email"] == "role-member1@example.com")

    promoted = client.put(
        "/groups/" + group_id + "/members/" + member_id + "/role",
        json={"role": "admin"},
        headers=admin_headers,
    )
    assert promoted.status_code == 200
    assert promoted.json()["role"] == "admin"

    demoted = client.put(
        "/groups/" + group_id + "/members/" + member_id + "/role",
        json={"role": "member"},
        headers=admin_headers,
    )
    assert demoted.status_code == 200
    assert demoted.json()["role"] == "member"


def test_non_admin_cannot_update_member_role(client):
    admin_headers = _register_and_login(client, "role-admin2@example.com")
    member_headers = _register_and_login(client, "role-member2@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post("/groups/" + group_id + "/members", json={"email": "role-member2@example.com"}, headers=admin_headers)
    members = client.get("/groups/" + group_id + "/members", headers=admin_headers).json()
    admin_user_id = next(m["user_id"] for m in members if m["email"] == "role-admin2@example.com")

    forbidden = client.put(
        "/groups/" + group_id + "/members/" + admin_user_id + "/role",
        json={"role": "member"},
        headers=member_headers,
    )
    assert forbidden.status_code == 403


def test_cannot_demote_last_admin(client):
    admin_headers = _register_and_login(client, "role-admin3@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    members = client.get("/groups/" + group_id + "/members", headers=admin_headers).json()
    admin_user_id = members[0]["user_id"]

    blocked = client.put(
        "/groups/" + group_id + "/members/" + admin_user_id + "/role",
        json={"role": "member"},
        headers=admin_headers,
    )
    assert blocked.status_code == 409


def test_demoting_one_of_several_admins_is_allowed(client):
    admin_headers = _register_and_login(client, "role-admin4@example.com")
    _register_and_login(client, "role-member4@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]
    client.post("/groups/" + group_id + "/members", json={"email": "role-member4@example.com"}, headers=admin_headers)
    members = client.get("/groups/" + group_id + "/members", headers=admin_headers).json()
    member_id = next(m["user_id"] for m in members if m["email"] == "role-member4@example.com")
    admin_user_id = next(m["user_id"] for m in members if m["email"] == "role-admin4@example.com")

    client.put(
        "/groups/" + group_id + "/members/" + member_id + "/role",
        json={"role": "admin"},
        headers=admin_headers,
    )

    # Two admins now, so demoting one of them is fine.
    demoted = client.put(
        "/groups/" + group_id + "/members/" + admin_user_id + "/role",
        json={"role": "member"},
        headers=admin_headers,
    )
    assert demoted.status_code == 200
    assert demoted.json()["role"] == "member"


def test_update_role_for_non_member_404s(client):
    admin_headers = _register_and_login(client, "role-admin5@example.com")
    group_id = client.post("/groups", json={"name": "G"}, headers=admin_headers).json()["id"]

    missing = client.put(
        "/groups/" + group_id + "/members/not-a-member/role",
        json={"role": "admin"},
        headers=admin_headers,
    )
    assert missing.status_code == 404


# --- Self-join by join code (`POST /groups/join`) ---------------------------


def _group_with_code(client, admin_email="joinadmin@example.com"):
    admin_headers = _register_and_login(client, admin_email)
    group = client.post("/groups", json={"name": "Join Me"}, headers=admin_headers).json()
    return admin_headers, group


def test_join_by_code_adds_a_member(client):
    admin_headers, group = _group_with_code(client)
    headers = _register_and_login(client, "bob@example.com", name="Bob")

    join = client.post("/groups/join", json={"join_code": group["join_code"]}, headers=headers)
    assert join.status_code == 200
    body = join.json()
    assert body["id"] == group["id"]
    assert body["role"] == "member"
    assert body["join_code"] == group["join_code"]

    assert [g["id"] for g in client.get("/groups", headers=headers).json()] == [group["id"]]
    members = client.get(f"/groups/{group['id']}/members", headers=admin_headers).json()
    assert {m["email"] for m in members} == {"joinadmin@example.com", "bob@example.com"}


def test_join_by_code_is_case_insensitive_and_trims(client):
    _, group = _group_with_code(client)
    headers = _register_and_login(client, "bob2@example.com")

    join = client.post(
        "/groups/join", json={"join_code": f"  {group['join_code'].lower()} "}, headers=headers
    )
    assert join.status_code == 200
    assert join.json()["id"] == group["id"]


def test_join_by_code_ignores_dashes_and_spaces_people_type(client):
    _, group = _group_with_code(client)
    headers = _register_and_login(client, "bob3@example.com")
    code = group["join_code"]

    for typed in (f"{code[:4].lower()}-{code[4:].lower()}", f"{code[:4]} {code[4:]}"):
        join = client.post("/groups/join", json={"join_code": typed}, headers=headers)
        assert join.status_code == 200, typed
        assert join.json()["id"] == group["id"]


def test_join_by_code_is_idempotent_and_keeps_existing_role(client):
    admin_headers, group = _group_with_code(client)
    headers = _register_and_login(client, "bob3@example.com")

    first = client.post("/groups/join", json={"join_code": group["join_code"]}, headers=headers)
    second = client.post("/groups/join", json={"join_code": group["join_code"]}, headers=headers)
    assert first.status_code == second.status_code == 200
    members = client.get(f"/groups/{group['id']}/members", headers=admin_headers).json()
    assert len(members) == 2

    # An admin following their own group's link gets their admin role back,
    # never a downgrade to member.
    again = client.post("/groups/join", json={"join_code": group["join_code"]}, headers=admin_headers)
    assert again.status_code == 200
    assert again.json()["role"] == "admin"


def test_join_by_code_clears_a_leftover_guest_flag(client, db_session):
    from app.db.models import GroupMembership, User

    _, group = _group_with_code(client)
    headers = _register_and_login(client, "saved@example.com")
    user = db_session.query(User).filter(User.email == "saved@example.com").one()
    db_session.add(
        GroupMembership(group_id=group["id"], user_id=user.id, role="member", is_guest=True)
    )
    db_session.commit()

    join = client.post("/groups/join", json={"join_code": group["join_code"]}, headers=headers)
    assert join.status_code == 200
    db_session.expire_all()
    membership = (
        db_session.query(GroupMembership)
        .filter(GroupMembership.group_id == group["id"], GroupMembership.user_id == user.id)
        .one()
    )
    assert membership.is_guest is False


def test_join_by_code_unknown_code_404(client):
    headers = _register_and_login(client, "lost@example.com")
    missing = client.post("/groups/join", json={"join_code": "NOPE1234"}, headers=headers)
    assert missing.status_code == 404
    blank = client.post("/groups/join", json={"join_code": "   "}, headers=headers)
    assert blank.status_code == 404


def test_join_by_code_requires_login(client):
    _, group = _group_with_code(client)
    anon = client.post("/groups/join", json={"join_code": group["join_code"]})
    assert anon.status_code == 401


def test_join_by_code_refuses_anonymous_participants(client, db_session):
    from app.core.security import create_access_token
    from app.db.models import User

    _, group = _group_with_code(client)
    participant = User(
        email="anon-x@participants.divisi.invalid",
        name="Guest",
        hashed_password="x",
        is_anonymous=True,
    )
    db_session.add(participant)
    db_session.commit()
    token = create_access_token(participant.id, participant.password_changed_at)

    join = client.post(
        "/groups/join",
        json={"join_code": group["join_code"]},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert join.status_code == 403


def test_join_by_code_refuses_the_demo_group(client, monkeypatch):
    from app.core.config import get_settings

    _, group = _group_with_code(client)
    monkeypatch.setattr(get_settings(), "demo_join_code", group["join_code"].lower())
    headers = _register_and_login(client, "visitor@example.com")

    join = client.post("/groups/join", json={"join_code": group["join_code"]}, headers=headers)
    assert join.status_code == 403
    assert client.get("/groups", headers=headers).json() == []
