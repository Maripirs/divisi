"""Custom pages and their blocks (M9): the generic routes, who may use them,
what guests see, and the slugs pages share with pieces."""

import io

import pytest
from sqlalchemy import text

from app.blocks.base import BlockConfig, BlockHandler
from app.blocks.checklist import ITEM_MAX_LENGTH, MAX_ITEMS
from app.blocks.registry import BLOCK_TYPES
from app.blocks.text import TEXT_MAX_LENGTH
from app.core import rate_limit
from app.core.security import create_guest_token
from app.db.models import CustomPage, GroupPage, PageBlock
from app.services import custom_pages as service


@pytest.fixture(autouse=True)
def _reset_rate_limit():
    rate_limit._hits.clear()
    yield
    rate_limit._hits.clear()


def _login(client, email):
    client.post("/auth/register", json={"email": email, "name": "Name", "password": "hunter22"})
    login = client.post("/auth/login", json={"email": email, "password": "hunter22"})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


class Choir:
    """A nicknamed group with an admin and a member, and shorthands for its
    custom page routes, as the admin unless told otherwise."""

    def __init__(self, client, name, password="s3cret"):
        self.client, self.name = client, name
        self.admin = _login(client, f"{name}-admin@example.com")
        self.member = _login(client, f"{name}-member@example.com")
        group = client.post("/groups", json={"name": name, "guest_password": password}, headers=self.admin).json()
        self.id, self.code = group["id"], group["join_code"]
        self.url = f"/groups/{self.id}/custom-pages"
        client.post(f"/groups/{self.id}/members", json={"email": f"{name}-member@example.com"}, headers=self.admin)
        client.put(f"/groups/{self.id}/nickname", json={"nickname": name}, headers=self.admin)

    def page(self, title="Picnic", **fields):
        res = self.client.post(self.url, json={"title": title}, headers=self.admin)
        assert res.status_code == 201, res.text
        if fields:
            res = self.client.patch(f"{self.url}/{res.json()['id']}", json=fields, headers=self.admin)
            assert res.status_code == 200, res.text
        return res.json()

    def pages(self, headers=None):
        res = self.client.get(self.url, headers=headers or self.admin)
        assert res.status_code == 200, res.text
        return res.json()

    def add(self, page, type_, config):
        return self.client.post(
            f"{self.url}/{page['id']}/blocks", json={"type": type_, "config": config}, headers=self.admin
        )

    def block(self, page, words="Hello"):
        res = self.add(page, "text", {"text": words})
        assert res.status_code == 201, res.text
        return res.json()

    def reorder(self, page, ids):
        return self.client.put(
            f"{self.url}/{page['id']}/blocks/order", json={"block_ids": ids}, headers=self.admin
        )

    def piece(self, title):
        res = self.client.post(
            "/library/pieces",
            data={"title": title, "owner_type": "group", "group_id": self.id},
            files={"pdf_file": ("piece.pdf", io.BytesIO(b"%PDF-1.4 fake"), "application/pdf")},
            headers=self.admin,
        )
        assert res.status_code == 201, res.text
        return res.json()["piece"]


@pytest.fixture()
def choir(client):
    return Choir(client, "sfcc")


def _checklist(*items, title=""):
    return {"title": title, "items": [{"id": id_, "text": words} for id_, words in items]}


# --- The extension point ---


class _CounterConfig(BlockConfig):
    start: int
    label: str = "Count"


def test_a_new_block_type_needs_only_its_registry_entry(client, choir, monkeypatch):
    """Create, read, update, reorder and delete on the generic routes."""
    monkeypatch.setitem(BLOCK_TYPES, "counter", BlockHandler(config=_CounterConfig))
    page = choir.page(audience="everyone")
    words = choir.block(page)

    res = choir.add(page, "counter", {"start": 3})
    assert res.status_code == 201, res.text
    counter = res.json()
    assert counter["type"] == "counter" and counter["config"] == {"start": 3, "label": "Count"}
    assert choir.add(page, "counter", {"start": "three"}).status_code == 422
    assert choir.add(page, "counter", {"start": 3, "extra": 1}).status_code == 422

    block_url = f"{choir.url}/{page['id']}/blocks/{counter['id']}"
    res = client.patch(block_url, json={"config": {"start": 5, "label": "Sopranos"}}, headers=choir.admin)
    assert res.json()["config"] == {"start": 5, "label": "Sopranos"}
    assert choir.reorder(page, [counter["id"], words["id"]]).status_code == 200

    guest = client.get(f"/guest/{choir.code}/tabs").json()["custom_pages"]
    for pages in (choir.pages(), choir.pages(choir.member), guest):
        assert [b["type"] for b in pages[0]["blocks"]] == ["counter", "text"]
        assert pages[0]["blocks"][0]["config"]["label"] == "Sopranos"

    assert client.delete(block_url, headers=choir.admin).status_code == 204
    assert [b["id"] for b in choir.pages()[0]["blocks"]] == [words["id"]]


def test_an_unknown_type_is_refused_on_write_and_harmless_on_read(client, choir, db_session):
    page = choir.page()
    known = choir.block(page)
    res = choir.add(page, "hologram", {})
    assert (res.status_code, res.json()["detail"]) == (422, "Unknown block type")

    # Written by a newer version, then rolled back.
    stored = PageBlock(page_id=page["id"], type="hologram", position=1, config={"secret": "x"})
    db_session.add(stored)
    db_session.commit()
    blocks = choir.pages(choir.member)[0]["blocks"]
    assert [b["type"] for b in blocks] == ["text", "hologram"]
    assert blocks[1]["config"] == {}

    url = f"{choir.url}/{page['id']}/blocks/{blocks[1]['id']}"
    assert client.patch(url, json={"config": {}}, headers=choir.admin).status_code == 422
    assert choir.reorder(page, [blocks[1]["id"], known["id"]]).status_code == 200
    assert client.delete(url, headers=choir.admin).status_code == 204


# --- Pages ---


def test_pages_are_listed_in_order_and_start_members_only(client, choir):
    first, second = choir.page("  Summer   picnic "), choir.page("Tour")
    assert first["title"] == "Summer picnic"
    assert (first["slug"], first["audience"], first["min_identity"]) == ("summer-picnic", "members", "anyone")
    assert first["group_id"] == choir.id and first["blocks"] == []
    assert choir.pages(choir.member) == [first, second]


@pytest.mark.parametrize("title", ["", "   ", "x" * (service.PAGE_TITLE_MAX_LENGTH + 1)])
def test_bad_titles_are_refused_with_a_sentence(client, choir, title):
    page = choir.page()
    for res in (
        client.post(choir.url, json={"title": title}, headers=choir.admin),
        client.patch(f"{choir.url}/{page['id']}", json={"title": title}, headers=choir.admin),
    ):
        assert res.status_code == 422
        assert isinstance(res.json()["detail"], str)


def test_deleting_a_page_takes_its_blocks(client, choir, db_session):
    db_session.execute(text("PRAGMA foreign_keys=ON"))
    page, kept = choir.page(), choir.page("Kept")
    choir.block(page)
    choir.block(kept)
    assert client.delete(f"{choir.url}/{page['id']}", headers=choir.admin).status_code == 204
    assert [p["title"] for p in choir.pages()] == ["Kept"]
    assert db_session.query(PageBlock).count() == 1
    # The freed slug can be used again.
    assert choir.page()["slug"] == "picnic"


def test_page_settings_save_covers_custom_pages_all_or_nothing(client, choir):
    page, other = choir.page(), Choir(client, "other").page()
    url = f"/groups/{choir.id}/page-settings"
    builtin = [{"page": "homework", "audience": "everyone"}]

    def save(page_id):
        body = {"pages": builtin, "custom_pages": [{"id": page_id, "audience": "everyone"}]}
        return client.put(url, json=body, headers=choir.admin)

    def homework():
        rows = client.get(url, headers=choir.admin).json()
        return next(r["audience"] for r in rows if r["page"] == "homework")

    assert save(other["id"]).status_code == 404
    assert homework() == "members"
    assert save(page["id"]).status_code == 200
    assert (homework(), choir.pages()[0]["audience"]) == ("everyone", "everyone")


# --- Blocks ---


def test_rewording_a_checklist_item_keeps_its_id(client, choir):
    page = choir.page()
    block = choir.add(page, "checklist", _checklist(("a1", "Folder"), ("b2", " Water "), title="Bring")).json()
    assert block["config"] == _checklist(("a1", "Folder"), ("b2", "Water"), title="Bring")
    res = client.patch(
        f"{choir.url}/{page['id']}/blocks/{block['id']}",
        json={"config": _checklist(("a1", "Black folder"), ("c3", "  "), ("b2", "Water"))},
        headers=choir.admin,
    )
    # The row left blank is dropped.
    assert res.json()["config"] == _checklist(("a1", "Black folder"), ("b2", "Water"))


@pytest.mark.parametrize(
    ("config", "reason"),
    [
        (_checklist(("a", "One"), ("a", "Two")), "same id"),
        (_checklist(("", "One")), "id"),
        (_checklist(("<b>", "One")), "id"),
        ({"items": [{"text": "No id"}]}, "id"),
        (_checklist(), "at least one"),
        (_checklist(("a", "  ")), "at least one"),
        (_checklist(("a", "x" * (ITEM_MAX_LENGTH + 1))), str(ITEM_MAX_LENGTH)),
        (_checklist(*((f"i{n}", "x") for n in range(MAX_ITEMS + 1))), str(MAX_ITEMS)),
        (_checklist(("a", "One"), title="x" * 121), "120"),
    ],
)
def test_bad_checklists_are_refused(client, choir, config, reason):
    res = choir.add(choir.page(), "checklist", config)
    assert res.status_code == 422
    assert reason in res.json()["detail"]


@pytest.mark.parametrize(
    "words",
    [
        "[site](https://example.com/a_b?c=1) and [mail](mailto:choir@example.com)",
        "[old](HTTP://example.com)",
        "See [Solo](see below) at 7:30 (not 8)",
        "<script>alert(1)</script>",
        "**bold** _italic_\n- one\n- two",
    ],
)
def test_text_is_stored_as_written(client, choir, words):
    assert choir.block(choir.page(), words)["config"] == {"text": words}


@pytest.mark.parametrize(
    "target",
    [
        "javascript:alert(1)",
        " JavaScript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:x",
        "file:///etc/passwd",
        "//evil.example",
        "/relative",
        "www.example.com",
        "https://",
        "mailto:",
    ],
)
def test_unsafe_links_are_refused(client, choir, target):
    res = choir.add(choir.page(), "text", {"text": f"Go [here]({target})"})
    assert res.status_code == 422
    assert "Links must start with" in res.json()["detail"]


@pytest.mark.parametrize("words", ["", " \n ", "x" * (TEXT_MAX_LENGTH + 1)])
def test_empty_or_endless_text_is_refused(client, choir, words):
    assert choir.add(choir.page(), "text", {"text": words}).status_code == 422


def test_reorder_needs_exactly_the_pages_blocks(client, choir):
    page, other = choir.page(), choir.page("Other")
    a, b, c = (choir.block(page, words)["id"] for words in "abc")
    foreign = choir.block(other)["id"]
    assert choir.reorder(page, [c, a, b]).status_code == 200
    for stale in ([a, b], [a, b, c, foreign], [a, b, foreign], [a, b, b], [a, b, c, c], []):
        res = choir.reorder(page, stale)
        assert res.status_code == 409
        assert "Someone else" in res.json()["detail"]
    assert [x["id"] for x in choir.pages()[0]["blocks"]] == [c, a, b]
    # A later block goes last, after a delete in the middle too.
    client.delete(f"{choir.url}/{page['id']}/blocks/{a}", headers=choir.admin)
    d = choir.block(page, "d")["id"]
    assert [x["id"] for x in choir.pages()[0]["blocks"]] == [c, b, d]


def test_limits_on_pages_and_blocks(client, choir, monkeypatch):
    monkeypatch.setattr(service, "MAX_PAGES_PER_GROUP", 2)
    monkeypatch.setattr(service, "MAX_BLOCKS_PER_PAGE", 2)
    page = choir.page()
    choir.page("Tour")
    res = client.post(choir.url, json={"title": "Third"}, headers=choir.admin)
    assert res.status_code == 409 and "up to 2 pages" in res.json()["detail"]
    choir.block(page)
    choir.block(page)
    res = choir.add(page, "text", {"text": "x"})
    assert res.status_code == 409 and "up to 2 blocks" in res.json()["detail"]
    assert Choir(client, "other").page()["title"] == "Picnic"


# --- Who may do what ---


def _writes(choir, page, block):
    base = f"{choir.url}/{page['id']}"
    return [
        ("PATCH", base, {"title": "Hacked", "audience": "everyone"}),
        ("POST", f"{base}/blocks", {"type": "text", "config": {"text": "Hacked"}}),
        ("PUT", f"{base}/blocks/order", {"block_ids": [block["id"]]}),
        ("PATCH", f"{base}/blocks/{block['id']}", {"config": {"text": "Hacked"}}),
        ("DELETE", f"{base}/blocks/{block['id']}", None),
        ("DELETE", base, None),
    ]


def test_only_admins_write_and_only_members_read(client, choir):
    page = choir.page(audience="everyone")
    block = choir.block(page)
    before = choir.pages()
    outsider = _login(client, "outsider@example.com")
    writes = [("POST", choir.url, {"title": "Hacked"}), *_writes(choir, page, block)]
    for headers, expected in ((choir.member, 403), (outsider, 403), ({}, 401)):
        for method, url, body in writes:
            assert client.request(method, url, json=body, headers=headers).status_code == expected, (method, url)
    res = client.get(choir.url, headers=outsider)
    assert (res.status_code, res.json()["detail"]) == (403, "Not a member of this group")
    assert client.get(choir.url).status_code == 401
    assert client.get("/groups/nope/custom-pages", headers=choir.admin).status_code == 404
    assert choir.pages() == before


def test_an_admin_cannot_reach_another_groups_pages_or_blocks(client, choir):
    page = choir.page()
    block = choir.block(page)
    other = Choir(client, "other")
    other_page = other.page()
    other.block(other_page)
    before = choir.pages()

    # Through the other group's own URLs, where they are an admin.
    for method, url, body in _writes(other, page, block):
        assert client.request(method, url, json=body, headers=other.admin).status_code == 404, (method, url)
    # Their own page, this group's block.
    url = f"{other.url}/{other_page['id']}/blocks/{block['id']}"
    assert client.patch(url, json={"config": {"text": "x"}}, headers=other.admin).status_code == 404
    assert client.delete(url, headers=other.admin).status_code == 404
    assert choir.pages() == before


# --- Guests ---


def test_guests_see_only_pages_open_to_everyone(client, choir):
    choir.page("Private")
    page = choir.page("Open", audience="everyone")
    choir.block(page)
    tabs = client.get(f"/guest/{choir.code}/tabs").json()
    assert [p["title"] for p in tabs["custom_pages"]] == ["Open"]
    assert [b["config"] for b in tabs["custom_pages"][0]["blocks"]] == [{"text": "Hello"}]


def test_a_join_link_works_with_only_a_custom_page_open(client, choir):
    client.put(
        f"/groups/{choir.id}/page-settings",
        json={"pages": [{"page": page.value, "audience": "members"} for page in GroupPage]},
        headers=choir.admin,
    )
    page = choir.page()
    assert client.get(f"/guest/{choir.code}").status_code == 404
    client.patch(f"{choir.url}/{page['id']}", json={"audience": "everyone"}, headers=choir.admin)
    res = client.get(f"/guest/{choir.code}")
    assert res.status_code == 200
    assert (res.json()["tracks_visible"], res.json()["pieces"]) == (False, [])


# --- Clean URLs ---


def test_pages_and_pieces_never_share_a_slug(client, choir):
    assert choir.piece("Der Abend")["slug"] == "der-abend"
    assert choir.page("Der Abend")["slug"] == "der-abend-2"
    assert choir.page("Picnic")["slug"] == "picnic"
    assert choir.piece("Picnic")["slug"] == "picnic-2"
    assert choir.page("Picnic")["slug"] == "picnic-3"
    # Another group has its own namespace.
    assert Choir(client, "other").page("Picnic")["slug"] == "picnic"


@pytest.mark.parametrize(
    ("title", "slug"),
    [("Homework", "homework-2"), ("Settings", "settings-2"), ("Primary", "primary-2"), ("合唱", "page"), ("Año nuevo", "ano-nuevo")],
)
def test_page_slugs_avoid_built_in_names(client, choir, title, slug):
    assert choir.page(title)["slug"] == slug


def test_renaming_a_page_keeps_its_slug(client, choir):
    page = choir.page("Picnic")
    res = client.patch(f"{choir.url}/{page['id']}", json={"title": "Summer party"}, headers=choir.admin)
    assert (res.json()["title"], res.json()["slug"]) == ("Summer party", "picnic")
    assert choir.page("Picnic")["slug"] == "picnic-2"


def test_page_by_clean_url_for_members(client, choir):
    choir.page("Picnic")
    url = "/nicknames/SFCC/pages/PICNIC"
    for headers in (choir.admin, choir.member):
        assert client.get(url, headers=headers).json() == {"group_id": choir.id}
    res = client.get(url, headers=_login(client, "outsider@example.com"))
    assert res.status_code == 404 and choir.id not in res.text
    assert client.get(url).status_code == 401
    assert client.get("/nicknames/sfcc/pages/nope", headers=choir.member).status_code == 404


def test_page_by_clean_url_for_guests(client, choir):
    choir.page("Private")
    choir.page("Open", audience="everyone")

    def resolved(slug):
        unlocked = client.post("/nicknames/sfcc/guest-auth", json={"password": "s3cret", "piece_slug": slug})
        resumed = client.post(
            "/nicknames/sfcc/guest-resume", json={"tokens": [create_guest_token(choir.id)], "piece_slug": slug}
        )
        assert unlocked.json()["piece_id"] is None
        assert unlocked.json()["page_slug"] == resumed.json()["page_slug"]
        return resumed.json()["page_slug"]

    assert resolved("OPEN") == "open"
    assert resolved("private") is None
    assert resolved("nope") is None
    wrong = client.post("/nicknames/sfcc/guest-auth", json={"password": "no", "piece_slug": "open"})
    assert wrong.status_code == 401


def test_a_season_reset_leaves_custom_pages_alone(client, choir, db_session):
    choir.block(choir.page())
    before = choir.pages()
    body = {
        "confirm_group_name": "sfcc",
        **dict.fromkeys(
            ("homework", "carpool", "weekly_notes", "responsibilities", "team_signups", "archive_pieces"), True
        ),
    }
    assert client.post(f"/groups/{choir.id}/season-reset", json=body, headers=choir.admin).status_code == 200
    assert choir.pages() == before
    assert db_session.query(CustomPage).count() == 1
