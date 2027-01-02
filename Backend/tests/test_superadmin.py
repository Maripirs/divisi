"""M8: the superadmin gate, account handover, group admins, and the public
group request form."""

import logging
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

import pytest

from app.api.deps import PARTICIPANT_COOKIE
from app.api.routes import auth as auth_routes
from app.core.config import get_settings
from app.core.security import (
    create_access_token,
    create_admin_preview_token,
    create_guest_token,
    create_participant_token,
    hash_reset_token,
)
from app.db.models import (
    Group,
    GroupMembership,
    GroupPageSettings,
    GroupRequest,
    GroupRequestStatus,
    GroupRole,
    PasswordResetToken,
    User,
)
from app.main import app

# Read off the whole app, not just the admin router, so a route added under
# `/admin` anywhere is covered.
ADMIN_ROUTES = [
    (method.upper(), path)
    for path, operations in app.openapi()["paths"].items()
    if path.startswith("/admin")
    for method in operations
]


def _headers(user, mint=create_access_token):
    return {"Authorization": f"Bearer {mint(user.id, user.password_changed_at)}"}


def _register(client, email, name="Name", password="hunter22"):
    assert client.post("/auth/register", json={"email": email, "name": name, "password": password}).status_code == 201
    return _login(client, email, password)


def _login(client, email, password):
    res = client.post("/auth/login", json={"email": email, "password": password})
    return {"Authorization": f"Bearer {res.json()['access_token']}"} if res.status_code == 200 else None


@pytest.fixture()
def owner(client, db_session):
    user = User(email="owner@example.com", name="Owner", hashed_password="x", is_superadmin=True)
    db_session.add(user)
    db_session.commit()
    return user


@pytest.fixture()
def as_owner(owner):
    return _headers(owner)


def _create(client, as_owner, email="new@example.com", name="Choir", **extra):
    return client.post(
        "/admin/groups",
        json={"name": name, "admin_email": email, "admin_name": "New Admin", **extra},
        headers=as_owner,
    )


def _token(link):
    return parse_qs(urlparse(link["url"]).query)["token"][0]


def _set_password(client, link, password="first-password"):
    return client.post("/auth/reset-password", json={"token": _token(link), "new_password": password})


# --- The gate ---


def _call(client, method, path, headers):
    return client.request(method, re.sub(r"\{\w+\}", "x", path), headers=headers, json={})


@pytest.mark.parametrize("method,path", ADMIN_ROUTES)
def test_every_admin_route_is_a_404_for_everyone_else(client, db_session, owner, method, path):
    def user(name, **fields):
        row = User(email=f"{name}@example.com", name=name, hashed_password="x", **fields)
        db_session.add(row)
        db_session.flush()
        return row

    member, group_admin = user("member"), user("admin")
    anonymous = user("anon", is_anonymous=True)
    # Can't happen through the app; the gate must still hold.
    flagged_anonymous = user("flagged", is_anonymous=True, is_superadmin=True)
    group = Group(name="G", join_code="ABCD2345")
    db_session.add(group)
    db_session.flush()
    db_session.add(GroupMembership(group_id=group.id, user_id=member.id, role=GroupRole.member))
    db_session.add(GroupMembership(group_id=group.id, user_id=group_admin.id, role=GroupRole.admin))
    db_session.commit()

    nobody = {
        "signed out": {},
        "garbage token": {"Authorization": "Bearer nope"},
        "member": _headers(member),
        "group admin": _headers(group_admin),
        "anonymous": _headers(anonymous),
        "flagged anonymous": _headers(flagged_anonymous),
        "guest token": {"Authorization": f"Bearer {create_guest_token(group.id)}"},
        "anonymous cookie": {"Cookie": f"{PARTICIPANT_COOKIE}={create_participant_token(anonymous.id, 'l')}"},
        "owner's id in a participant cookie": {
            "Cookie": f"{PARTICIPANT_COOKIE}={create_participant_token(owner.id, 'l')}"
        },
    }
    unknown_path = client.get("/no-such-path")
    for who, headers in nobody.items():
        res = _call(client, method, path, headers)
        assert (res.status_code, res.json()) == (404, unknown_path.json()), who

    # Stopped earlier, by the app-wide read-only rule, on anything but a read.
    preview = _call(client, method, path, _headers(owner, create_admin_preview_token))
    assert preview.status_code == (404 if method == "GET" else 403)


def test_the_gate_opens_for_a_superadmin(client, as_owner):
    assert len(ADMIN_ROUTES) >= 9
    assert client.get("/admin/groups", headers=as_owner).status_code == 200
    assert client.get("/admin/requests", headers=as_owner).json() == []


def test_post_groups_is_superadmin_only(client, as_owner, owner, real_group_gate):
    member = _register(client, "m@example.com")
    assert client.post("/groups", json={"name": "G"}).status_code == 401
    assert client.post("/groups", json={"name": "G"}, headers=member).status_code == 403
    res = client.post("/groups", json={"name": "G"}, headers=as_owner)
    assert res.status_code == 201 and res.json()["role"] == "admin"


def test_no_request_body_or_parameter_mentions_is_superadmin(client):
    schema = app.openapi()

    def mentions(node, seen):
        if isinstance(node, dict):
            ref = node.get("$ref")
            if ref and ref not in seen:
                seen.add(ref)
                if mentions(schema["components"]["schemas"][ref.rsplit("/", 1)[1]], seen):
                    return True
            return any(k in ("is_superadmin", "unclaimed") or mentions(v, seen) for k, v in node.items())
        if isinstance(node, list):
            return any(mentions(v, seen) for v in node)
        return node in ("is_superadmin", "unclaimed")

    returning = set()
    for path, operations in schema["paths"].items():
        for method, operation in operations.items():
            assert not mentions([operation.get("requestBody"), operation.get("parameters")], set()), (method, path)
            if mentions(operation["responses"], set()):
                returning.add((method, path))
    # And only these say it back, `/admin` being behind the gate.
    assert {r for r in returning if not r[1].startswith("/admin")} == {("get", "/auth/me")}


def test_sending_is_superadmin_anyway_does_nothing(client, db_session):
    flag = {"is_superadmin": True, "unclaimed": True}
    client.post("/auth/register", json={"email": "s@example.com", "name": "S", "password": "hunter22", **flag})
    headers = _login(client, "s@example.com", "hunter22")
    update = client.put("/auth/me", json={"name": "S2", **flag}, headers=headers)
    assert "is_superadmin" not in update.json()
    assert client.get("/auth/me", headers=headers).json()["is_superadmin"] is False
    user = db_session.query(User).filter_by(email="s@example.com").one()
    assert (user.is_superadmin, user.unclaimed) == (False, False)


def test_me_tells_a_superadmin(client, as_owner):
    assert client.get("/auth/me", headers=as_owner).json()["is_superadmin"] is True


# --- Creating a group and handing over the account ---


def test_create_group_for_a_new_email(client, db_session, owner, as_owner, caplog):
    with caplog.at_level(logging.DEBUG):
        res = _create(client, as_owner, email=" New@Example.com ")
    assert res.status_code == 201
    body = res.json()
    assert body["admin"]["outcome"] == "created" and body["admin"]["email"] == "new@example.com"
    link = body["admin"]["link"]
    assert link["url"].startswith(get_settings().frontend_base_url + "/reset-password?token=")
    raw = _token(link)
    assert raw not in caplog.text
    record = db_session.query(PasswordResetToken).one()
    assert record.token_hash == hash_reset_token(raw)
    lifetime = datetime.fromisoformat(link["expires_at"]) - datetime.now(timezone.utc)
    assert timedelta(days=6, hours=23) < lifetime <= timedelta(days=7)

    memberships = db_session.query(GroupMembership).filter_by(group_id=body["group_id"]).all()
    assert [(m.user_id, m.role) for m in memberships] == [(body["admin"]["user_id"], GroupRole.admin)]
    assert client.get("/groups", headers=as_owner).json() == []
    assert db_session.query(GroupPageSettings).filter_by(group_id=body["group_id"]).count() > 0

    listed = client.get("/admin/groups", headers=as_owner).json()
    assert [(g["name"], g["member_count"], g["admins"][0]["unclaimed"]) for g in listed] == [("Choir", 1, True)]

    assert _set_password(client, link).status_code == 200
    headers = _login(client, "new@example.com", "first-password")
    assert [g["role"] for g in client.get("/groups", headers=headers).json()] == ["admin"]
    assert client.get("/admin/groups", headers=as_owner).json()[0]["admins"][0]["unclaimed"] is False
    # Single use.
    assert _set_password(client, link, "another-password").status_code == 400


def test_an_existing_email_gets_no_link_and_keeps_its_password(client, db_session, as_owner):
    _register(client, "known@example.com", name="Known", password="their-password")
    before = db_session.query(User).filter_by(email="known@example.com").one().hashed_password
    admin = _create(client, as_owner, email="KNOWN@example.com").json()["admin"]
    assert (admin["outcome"], admin["link"], admin["name"]) == ("added", None, "Known")
    db_session.expire_all()
    assert db_session.query(User).filter_by(email="known@example.com").one().hashed_password == before
    assert db_session.query(PasswordResetToken).count() == 0
    assert _login(client, "known@example.com", "their-password")


def test_an_expired_link_is_refused_and_can_be_replaced(client, db_session, as_owner):
    created = _create(client, as_owner).json()
    record = db_session.query(PasswordResetToken).one()
    record.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db_session.commit()
    first = created["admin"]["link"]
    assert _set_password(client, first).status_code == 400

    url = f"/admin/groups/{created['group_id']}/admins/{created['admin']['user_id']}/set-password-link"
    second = client.post(url, headers=as_owner).json()
    third = client.post(url, headers=as_owner).json()
    # Each new link replaces the one before it.
    assert _set_password(client, second).status_code == 400
    assert _set_password(client, third).status_code == 200
    # Claimed now, so never again.
    assert client.post(url, headers=as_owner).status_code == 409


def test_no_link_for_an_account_nobody_handed_over(client, db_session, as_owner):
    _register(client, "known@example.com")
    created = _create(client, as_owner, email="known@example.com").json()
    url = f"/admin/groups/{created['group_id']}/admins/{created['admin']['user_id']}/set-password-link"
    assert client.post(url, headers=as_owner).status_code == 409
    assert db_session.query(PasswordResetToken).count() == 0
    assert client.post(f"/admin/groups/{created['group_id']}/admins/nope/set-password-link", headers=as_owner).status_code == 404


def test_a_google_sign_in_claims_the_account_and_kills_the_link(client, db_session, as_owner, monkeypatch):
    created = _create(client, as_owner).json()
    settings = get_settings()
    monkeypatch.setattr(settings, "google_client_id", "id")
    monkeypatch.setattr(settings, "google_client_secret", "secret")
    monkeypatch.setattr(
        auth_routes,
        "google_exchange_code",
        lambda *a: {"provider_user_id": "g1", "email": "new@example.com", "name": "New"},
    )
    client.cookies.set(auth_routes.OAUTH_STATE_COOKIE, "st")
    res = client.get("/auth/oauth/google/callback?code=c&state=st", follow_redirects=False)
    assert "token=" in res.headers["location"]

    assert _set_password(client, created["admin"]["link"]).status_code == 400
    url = f"/admin/groups/{created['group_id']}/admins/{created['admin']['user_id']}/set-password-link"
    assert client.post(url, headers=as_owner).status_code == 409


# --- Group admins ---


def test_add_promote_demote_and_remove_admins(client, as_owner):
    created = _create(client, as_owner).json()
    first_id = created["admin"]["user_id"]
    admins = f"/admin/groups/{created['group_id']}/admins"

    # The last admin stays, however you ask.
    assert client.post(f"{admins}/{first_id}/demote", headers=as_owner).status_code == 409
    assert client.delete(f"{admins}/{first_id}", headers=as_owner).status_code == 409

    # A new email needs a name, an existing one doesn't.
    assert client.post(admins, json={"email": "two@example.com", "name": " "}, headers=as_owner).status_code == 400
    _register(client, "two@example.com")
    added = client.post(admins, json={"email": "two@example.com"}, headers=as_owner).json()
    assert (added["outcome"], added["link"]) == ("added", None)
    assert client.post(admins, json={"email": "two@example.com"}, headers=as_owner).json()["outcome"] == "unchanged"

    assert client.post(f"{admins}/{added['user_id']}/demote", headers=as_owner).status_code == 204
    group = client.get("/admin/groups", headers=as_owner).json()[0]
    assert (group["member_count"], [a["user_id"] for a in group["admins"]]) == (2, [first_id])
    # A plain member isn't an admin to remove.
    assert client.delete(f"{admins}/{added['user_id']}", headers=as_owner).status_code == 404

    assert client.post(admins, json={"email": "two@example.com"}, headers=as_owner).json()["outcome"] == "promoted"
    assert client.delete(f"{admins}/{first_id}", headers=as_owner).status_code == 204
    group = client.get("/admin/groups", headers=as_owner).json()[0]
    assert (group["member_count"], [a["user_id"] for a in group["admins"]]) == (1, [added["user_id"]])


def test_adding_a_new_email_to_an_existing_group_returns_a_link(client, as_owner):
    created = _create(client, as_owner).json()
    res = client.post(
        f"/admin/groups/{created['group_id']}/admins",
        json={"email": "two@example.com", "name": "Two"},
        headers=as_owner,
    ).json()
    assert res["outcome"] == "created"
    assert _set_password(client, res["link"]).status_code == 200


# --- Requests ---

REQUEST = {"group_name": " Town Choir ", "requester_name": "Ana", "email": "Ana@Example.com", "note": " "}


def test_a_request_says_nothing_about_accounts(client, db_session):
    _register(client, "ana@example.com")
    known = client.post("/group-requests", json=REQUEST)
    unknown = client.post("/group-requests", json={**REQUEST, "email": "nobody@example.com"})
    repeat = client.post("/group-requests", json=REQUEST)
    assert known.status_code == unknown.status_code == repeat.status_code == 202
    assert known.json() == unknown.json() == repeat.json()
    rows = db_session.query(GroupRequest).order_by(GroupRequest.created_at).all()
    assert [(r.group_name, r.email, r.note) for r in rows] == [
        ("Town Choir", "ana@example.com", None),
        ("Town Choir", "nobody@example.com", None),
    ]


@pytest.mark.parametrize(
    "bad",
    [{"group_name": " "}, {"group_name": "x" * 121}, {"requester_name": ""}, {"email": "nope"}, {"note": "x" * 1001}],
)
def test_bad_requests_are_refused(client, bad):
    assert client.post("/group-requests", json={**REQUEST, **bad}).status_code == 422


def test_requests_are_rate_limited(client):
    statuses = [client.post("/group-requests", json=REQUEST).status_code for _ in range(6)]
    assert statuses == [202] * 5 + [429]


def test_approving_happens_only_when_the_group_is_created(client, db_session, as_owner, monkeypatch):
    client.post("/group-requests", json=REQUEST)
    request_id = client.get("/admin/requests", headers=as_owner).json()[0]["id"]

    def boom(*args, **kwargs):
        raise RuntimeError("boom")

    with monkeypatch.context() as patch:
        patch.setattr("app.api.routes.admin.assign_group_admin", boom)
        with pytest.raises(RuntimeError):
            _create(client, as_owner, request_id=request_id)
    assert len(client.get("/admin/requests", headers=as_owner).json()) == 1
    assert client.get("/admin/groups", headers=as_owner).json() == []

    assert _create(client, as_owner, request_id=request_id).status_code == 201
    assert client.get("/admin/requests", headers=as_owner).json() == []
    db_session.expire_all()
    row = db_session.query(GroupRequest).one()
    assert row.status == GroupRequestStatus.approved and row.handled_at is not None
    # A second click doesn't make a second group.
    assert _create(client, as_owner, request_id=request_id).status_code == 409
    assert len(client.get("/admin/groups", headers=as_owner).json()) == 1
    assert _create(client, as_owner, request_id="nope").status_code == 404


def test_dismissing_removes_it_from_the_list(client, db_session, as_owner):
    client.post("/group-requests", json=REQUEST)
    request_id = client.get("/admin/requests", headers=as_owner).json()[0]["id"]
    url = f"/admin/requests/{request_id}/dismiss"
    assert client.post(url, headers=as_owner).status_code == 204
    assert client.get("/admin/requests", headers=as_owner).json() == []
    assert client.post(url, headers=as_owner).status_code == 409
    assert db_session.query(GroupRequest).one().status == GroupRequestStatus.dismissed
