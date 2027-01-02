"""Set lists: who can read and change them, ordering, and what a member
sees when a piece is archived, undistributed, or deleted."""

import io

from sqlalchemy import text


def _login(client, email):
    client.post("/auth/register", json={"email": email, "name": "Name", "password": "hunter22"})
    token = client.post("/auth/login", json={"email": email, "password": "hunter22"}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _piece(client, admin, group_id, title, *, music=True, distribute=True):
    files = {"pdf_file": ("p.pdf", io.BytesIO(b"%PDF-1.4 fake"), "application/pdf")}
    if music:
        files["file"] = ("p.xml", io.BytesIO(b"<musicxml/>"), "application/xml")
    body = client.post(
        "/library/pieces",
        data={"title": title, "owner_type": "group", "group_id": group_id},
        files=files,
        headers=admin,
    ).json()
    piece_id, version_id = body["piece"]["id"], body["version"]["id"]
    if distribute:
        client.post(f"/library/versions/{version_id}/submit", headers=admin)
        client.post(f"/library/versions/{version_id}/approve", headers=admin)
        res = client.post(f"/library/pieces/{piece_id}/versions/{version_id}/distribute", headers=admin)
        assert res.status_code < 300, res.text
    return piece_id, version_id


def _setup(client):
    admin, member = _login(client, "admin@example.com"), _login(client, "member@example.com")
    group_id = client.post("/groups", json={"name": "Choir"}, headers=admin).json()["id"]
    client.post(f"/groups/{group_id}/members", json={"email": "member@example.com"}, headers=admin)
    return admin, member, group_id


def _create(client, admin, group_id, name, piece_ids=()):
    res = client.post(
        f"/groups/{group_id}/set-lists", json={"name": name, "piece_ids": list(piece_ids)}, headers=admin
    )
    assert res.status_code == 201, res.text
    return res.json()


def _ids(set_list):
    return [item["piece_id"] for item in set_list["items"]]


def test_several_named_lists_keep_their_own_order(client):
    admin, member, group_id = _setup(client)
    a, version_a = _piece(client, admin, group_id, "A")
    b, _ = _piece(client, admin, group_id, "B", music=False)
    _create(client, admin, group_id, "  Spring concert ", [b, a, b])
    _create(client, admin, group_id, "Tuesday", [a])

    lists = client.get(f"/groups/{group_id}/set-lists", headers=member).json()
    assert [s["name"] for s in lists] == ["Tuesday", "Spring concert"]
    assert _ids(lists[1]) == [b, a, b]
    first, second, _encore = lists[1]["items"]
    assert (first["has_music"], first["has_pdf"]) == (False, True)
    assert (second["title"], second["has_music"], second["version_id"]) == ("A", True, version_a)


def test_update_renames_and_replaces_the_order_independently(client):
    admin, _member, group_id = _setup(client)
    a, _ = _piece(client, admin, group_id, "A")
    b, _ = _piece(client, admin, group_id, "B")
    url = f"/set-lists/{_create(client, admin, group_id, 'Old', [a, b])['id']}"

    renamed = client.patch(url, json={"name": "New"}, headers=admin).json()
    assert (renamed["name"], _ids(renamed)) == ("New", [a, b])
    reordered = client.patch(url, json={"piece_ids": [b, a]}, headers=admin).json()
    assert (reordered["name"], _ids(reordered)) == ("New", [b, a])
    assert _ids(client.get(url, headers=admin).json()) == [b, a]


def test_members_read_only_and_outsiders_shut_out(client):
    admin, member, group_id = _setup(client)
    outsider = _login(client, "outsider@example.com")
    url = f"/set-lists/{_create(client, admin, group_id, 'Concert')['id']}"

    assert client.get(url, headers=member).status_code == 200
    assert client.post(f"/groups/{group_id}/set-lists", json={"name": "X"}, headers=member).status_code == 403
    assert client.patch(url, json={"name": "X"}, headers=member).status_code == 403
    assert client.delete(url, headers=member).status_code == 403
    assert client.get(url, headers=outsider).status_code == 403
    assert client.get(f"/groups/{group_id}/set-lists", headers=outsider).status_code == 403

    assert client.delete(url, headers=admin).status_code == 204
    assert client.get(url, headers=admin).status_code == 404


def test_turning_tracks_off_shuts_members_out_but_not_admins(client):
    admin, member, group_id = _setup(client)
    set_list = _create(client, admin, group_id, "Concert")
    urls = [f"/groups/{group_id}/set-lists", f"/set-lists/{set_list['id']}"]

    def statuses(headers):
        return [client.get(url, headers=headers).status_code for url in urls]

    def set_tracks(enabled):
        client.put(
            f"/groups/{group_id}/page-settings",
            json={"pages": [{"page": "tracks", "enabled": enabled}]},
            headers=admin,
        )

    set_tracks(False)
    assert statuses(member) == [403, 403]
    assert statuses(admin) == [200, 200]
    set_tracks(True)
    assert statuses(member) == [200, 200]


def test_rejects_blank_name_and_foreign_pieces(client):
    admin, _member, group_id = _setup(client)
    other_group = client.post("/groups", json={"name": "Other"}, headers=admin).json()["id"]
    foreign, _ = _piece(client, admin, other_group, "Foreign")
    mine, _ = _piece(client, admin, group_id, "Mine")
    url = f"/groups/{group_id}/set-lists"
    assert client.post(url, json={"name": "   "}, headers=admin).status_code == 422
    assert client.post(url, json={"name": "X", "piece_ids": [foreign]}, headers=admin).status_code == 400
    # A rejected update leaves the saved order alone.
    set_list = _create(client, admin, group_id, "Concert", [mine])
    detail = f"/set-lists/{set_list['id']}"
    assert client.patch(detail, json={"piece_ids": [foreign]}, headers=admin).status_code == 400
    assert _ids(client.get(detail, headers=admin).json()) == [mine]


def test_archived_and_undistributed_pieces_show_to_admins_only(client):
    admin, member, group_id = _setup(client)
    archived, _ = _piece(client, admin, group_id, "Archived")
    draft, _ = _piece(client, admin, group_id, "Draft", distribute=False)
    live, _ = _piece(client, admin, group_id, "Live")
    url = f"/set-lists/{_create(client, admin, group_id, 'Concert', [archived, draft, live])['id']}"
    client.post(f"/library/pieces/{archived}/archive", headers=admin)

    assert _ids(client.get(url, headers=member).json()) == [live]
    seen = client.get(url, headers=admin).json()
    assert _ids(seen) == [archived, draft, live]
    assert [i["archived"] for i in seen["items"]] == [True, False, False]
    assert seen["items"][1]["version_id"] is None


def test_deleting_a_piece_takes_it_off_every_list(client, db_session):
    db_session.execute(text("PRAGMA foreign_keys=ON"))
    admin, _member, group_id = _setup(client)
    a, _ = _piece(client, admin, group_id, "A")
    b, _ = _piece(client, admin, group_id, "B")
    url = f"/set-lists/{_create(client, admin, group_id, 'Concert', [a, b])['id']}"
    res = client.delete(f"/library/pieces/{a}", headers=admin)
    assert res.status_code == 204, res.text
    assert _ids(client.get(url, headers=admin).json()) == [b]
