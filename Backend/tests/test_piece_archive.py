"""Admin-only piece archive: `POST /library/pieces/{id}/archive` / `restore`
and the visibility rules `Piece.archived_at` drives for members and guests."""

import io

import pytest

from app.core import rate_limit


@pytest.fixture(autouse=True)
def _reset_rate_limit():
    rate_limit._hits.clear()
    yield
    rate_limit._hits.clear()


def _register_and_login(client, email, name="Name", password="hunter22"):
    client.post("/auth/register", json={"email": email, "name": name, "password": password})
    login = client.post("/auth/login", json={"email": email, "password": password})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _setup(client, prefix):
    """A group with an admin, a member, and one distributed piece."""
    admin = _register_and_login(client, f"{prefix}-admin@example.com")
    member = _register_and_login(client, f"{prefix}-member@example.com")
    group = client.post("/groups", json={"name": "Choir"}, headers=admin).json()
    client.post(f"/groups/{group['id']}/members", json={"email": f"{prefix}-member@example.com"}, headers=admin)
    upload = client.post(
        "/library/pieces",
        data={"title": "Requiem", "owner_type": "group", "group_id": group["id"]},
        files={
            "file": ("piece.xml", io.BytesIO(b"<musicxml/>"), "application/xml"),
            "pdf_file": ("piece.pdf", io.BytesIO(b"%PDF-1.4 fake"), "application/pdf"),
        },
        headers=admin,
    ).json()
    piece_id = upload["piece"]["id"]
    version_id = upload["version"]["id"]
    client.post(f"/library/versions/{version_id}/submit", headers=admin)
    client.post(f"/library/versions/{version_id}/approve", headers=admin)
    client.post(f"/library/pieces/{piece_id}/versions/{version_id}/distribute", headers=admin)
    return admin, member, group, piece_id, version_id


def _library_ids(client, headers):
    return [e["piece_id"] for e in client.get("/library/pieces", headers=headers).json()]


def test_only_a_group_admin_can_archive_and_restore(client):
    admin, member, _group, piece_id, _ = _setup(client, "perm")
    outsider = _register_and_login(client, "perm-outsider@example.com")

    assert client.post(f"/library/pieces/{piece_id}/archive", headers=member).status_code == 403
    assert client.post(f"/library/pieces/{piece_id}/archive", headers=outsider).status_code == 403

    archived = client.post(f"/library/pieces/{piece_id}/archive", headers=admin)
    assert archived.status_code == 200
    assert archived.json()["archived_at"] is not None

    # Restore is the same admin-only boundary.
    assert client.post(f"/library/pieces/{piece_id}/restore", headers=member).status_code == 403

    restored = client.post(f"/library/pieces/{piece_id}/restore", headers=admin)
    assert restored.status_code == 200
    assert restored.json()["archived_at"] is None


def test_personal_piece_cannot_be_archived(client):
    headers = _register_and_login(client, "solo-archive@example.com")
    upload = client.post(
        "/library/pieces",
        data={"title": "Mine", "owner_type": "user"},
        files={"file": ("piece.xml", io.BytesIO(b"<musicxml/>"), "application/xml")},
        headers=headers,
    ).json()
    assert client.post(f"/library/pieces/{upload['piece']['id']}/archive", headers=headers).status_code == 400


def test_archived_piece_hidden_from_member_but_admin_still_sees_it(client):
    admin, member, _group, piece_id, version_id = _setup(client, "vis")
    client.post(f"/library/pieces/{piece_id}/archive", headers=admin)

    assert piece_id not in _library_ids(client, member)
    admin_entries = {e["piece_id"]: e for e in client.get("/library/pieces", headers=admin).json()}
    assert admin_entries[piece_id]["archived_at"] is not None

    # Direct access by a member 404s, same as a piece that doesn't exist.
    assert client.get(f"/library/versions/{version_id}/file", headers=member).status_code == 404
    assert client.get(f"/library/versions/{version_id}/pdf", headers=member).status_code == 404
    assert client.get("/piece-markup", params={"piece_id": piece_id}, headers=member).status_code == 404
    assert client.get("/annotations", params={"piece_id": piece_id}, headers=member).status_code == 404
    assert (
        client.post(
            f"/library/pieces/{piece_id}/versions",
            files={"file": ("v2.xml", io.BytesIO(b"<musicxml/>"), "application/xml")},
            headers=member,
        ).status_code
        == 404
    )

    # The admin keeps full access.
    assert client.get(f"/library/versions/{version_id}/file", headers=admin).status_code == 200
    assert client.get("/piece-markup", params={"piece_id": piece_id}, headers=admin).status_code == 200


def test_restore_makes_the_piece_visible_again(client):
    admin, member, _group, piece_id, version_id = _setup(client, "restore")
    client.post(f"/library/pieces/{piece_id}/archive", headers=admin)
    client.post(f"/library/pieces/{piece_id}/restore", headers=admin)

    assert piece_id in _library_ids(client, member)
    assert client.get(f"/library/versions/{version_id}/file", headers=member).status_code == 200


def test_archived_piece_hidden_from_guests(client):
    admin, _member, group, piece_id, _ = _setup(client, "guest")
    code = group["join_code"]
    assert client.get(f"/guest/{code}/pieces/{piece_id}/file").status_code == 200

    client.post(f"/library/pieces/{piece_id}/archive", headers=admin)

    assert client.get(f"/guest/{code}").json()["pieces"] == []
    assert client.get(f"/guest/{code}/pieces/{piece_id}/file").status_code == 404
    assert client.get(f"/guest/{code}/pieces/{piece_id}/pdf").status_code == 404
    assert client.get(f"/guest/pieces/{piece_id}/owner").status_code == 404
