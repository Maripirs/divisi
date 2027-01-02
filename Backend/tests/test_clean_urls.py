"""Clean URLs: group nicknames (`/sfcc`), piece slugs (`/sfcc/der-abend`),
and the `/nicknames/...` lookups behind them. The security tests (nothing
unauthenticated maps a nickname to a join code, group id, or member data;
a group without a guest password never grants access through its nickname)
are the point of this file."""

import importlib.util
import io
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

from app.core import rate_limit
from app.core.security import create_guest_token
from app.db.session import Base
from app.services import clean_urls
from app.services.clean_urls import (
    GROUP_TAB_SEGMENTS,
    RESERVED_NICKNAMES,
    RESERVED_PIECE_SLUGS,
    NicknameError,
    pick_unique_slug,
    slugify,
    validate_nickname,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PATH = (
    Path(__file__).resolve().parents[1]
    / "app/db/migrations/versions/b8e4d2a6c1f3_add_group_nickname_and_piece_slug.py"
)


@pytest.fixture(autouse=True)
def _reset_rate_limit():
    rate_limit._hits.clear()
    yield
    rate_limit._hits.clear()


def _register_and_login(client, email, name="Name", password="hunter22"):
    client.post("/auth/register", json={"email": email, "name": name, "password": password})
    login = client.post("/auth/login", json={"email": email, "password": password})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _upload(client, headers, group_id, title, distribute=True):
    """A PDF-only group piece, optionally taken all the way to distributed."""
    upload = client.post(
        "/library/pieces",
        data={"title": title, "owner_type": "group", "group_id": group_id},
        files={"pdf_file": ("piece.pdf", io.BytesIO(b"%PDF-1.4 fake"), "application/pdf")},
        headers=headers,
    ).json()
    piece, version_id = upload["piece"], upload["version"]["id"]
    if distribute:
        client.post(f"/library/versions/{version_id}/submit", headers=headers)
        client.post(f"/library/versions/{version_id}/approve", headers=headers)
        client.post(f"/library/pieces/{piece['id']}/versions/{version_id}/distribute", headers=headers)
    return piece


def _setup(client, prefix, nickname="sfcc", password=None):
    """A group with an admin and a member, nicknamed, optionally with a
    guest password."""
    admin = _register_and_login(client, f"{prefix}-admin@example.com")
    member = _register_and_login(client, f"{prefix}-member@example.com")
    group = client.post("/groups", json={"name": "San Francisco City Chorus", "guest_password": password}, headers=admin).json()
    client.post(f"/groups/{group['id']}/members", json={"email": f"{prefix}-member@example.com"}, headers=admin)
    res = client.put(f"/groups/{group['id']}/nickname", json={"nickname": nickname}, headers=admin)
    assert res.status_code == 200, res.text
    return admin, member, group


# --- Nickname rules (pure) ---


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("sfcc", "sfcc"),
        ("SFCC", "sfcc"),
        ("  Sf-City-2  ", "sf-city-2"),
        ("ab", "ab"),
        ("a" * 40, "a" * 40),
        (None, None),
        ("", None),
        ("   ", None),
    ],
)
def test_validate_nickname_normalizes(raw, expected):
    assert validate_nickname(raw) == expected


@pytest.mark.parametrize(
    "raw",
    ["a", "a" * 41, "-sfcc", "sfcc-", "sf--cc", "sf_cc", "sf cc", "sf.cc", "café", "sf/cc", "sf?cc"],
)
def test_validate_nickname_rejects_bad_format(raw):
    with pytest.raises(NicknameError):
        validate_nickname(raw)


@pytest.mark.parametrize("raw", ["home", "login", "groups", "piece", "join", "api", "admin", "www", "Settings", "es"])
def test_validate_nickname_rejects_reserved(raw):
    with pytest.raises(NicknameError, match="reserved"):
        validate_nickname(raw)


def test_every_frontend_top_level_route_and_static_entry_is_reserved():
    """The reserved list must cover every first URL segment the Frontend
    already owns, or a nickname could shadow (or be shadowed by) a real
    page. Reads the Frontend tree straight from the repo checkout."""
    routes_dir = REPO_ROOT / "Frontend/src/routes"
    static_dir = REPO_ROOT / "Frontend/static"
    if not routes_dir.is_dir():
        pytest.skip("Frontend checkout not present")
    # `[nickname=nickname]` is the clean URL route itself, not a literal segment.
    route_segments = {p.name for p in routes_dir.iterdir() if p.is_dir() and not p.name.startswith("[")}
    static_entries = {p.name for p in static_dir.iterdir() if not p.name.startswith(".")} if static_dir.is_dir() else set()
    # Generated at build time (`vite.config.ts` copies pdfjs assets), so
    # not always on disk yet, but always served.
    static_entries.add("pdfjs")
    missing = {s for s in route_segments | static_entries if s.lower() not in RESERVED_NICKNAMES}
    assert not missing, f"add these to RESERVED_NICKNAMES: {sorted(missing)}"


# --- Piece slugs (pure) ---


@pytest.mark.parametrize(
    ("title", "expected"),
    [
        ("Der Abend", "der-abend"),
        ("Fauré: Les Djinns", "faure-les-djinns"),
        ("  Didn't It Rain?!  ", "didnt-it-rain"),
        ("Didn\u2019t It Rain", "didnt-it-rain"),
        ("Großer Gott", "grosser-gott"),
        ("Ave María (SSA)", "ave-maria-ssa"),
        ("Ærø Straße", "aero-strasse"),
        ("!!!", "piece"),
        ("日本の歌", "piece"),
        ("a" * 80, "a" * 60),
        ("word " * 20, ("word-" * 12).rstrip("-")),
    ],
)
def test_slugify(title, expected):
    assert slugify(title) == expected


def test_pick_unique_slug_numbers_collisions_and_skips_reserved():
    assert pick_unique_slug("der-abend", set()) == "der-abend"
    assert pick_unique_slug("der-abend", {"der-abend"}) == "der-abend-2"
    assert pick_unique_slug("der-abend", {"der-abend", "der-abend-2"}) == "der-abend-3"
    for tab in GROUP_TAB_SEGMENTS:
        assert pick_unique_slug(tab, set()) == f"{tab}-2"
    assert pick_unique_slug("homework", {"homework-2"}) == "homework-3"


def test_every_tab_segment_is_a_reserved_piece_slug():
    assert set(GROUP_TAB_SEGMENTS) <= RESERVED_PIECE_SLUGS


# --- PUT /groups/{id}/nickname ---


def test_admin_sets_nickname_and_it_shows_on_group_out(client):
    admin, member, group = _setup(client, "set", nickname="SFCC")
    mine = client.get("/groups", headers=admin).json()
    assert mine[0]["nickname"] == "sfcc"
    assert client.get("/groups", headers=member).json()[0]["nickname"] == "sfcc"


def test_only_an_admin_can_set_the_nickname(client):
    admin, member, group = _setup(client, "perm")
    outsider = _register_and_login(client, "perm-outsider@example.com")
    for headers in (member, outsider):
        res = client.put(f"/groups/{group['id']}/nickname", json={"nickname": "mine"}, headers=headers)
        assert res.status_code == 403
    assert client.put(f"/groups/{group['id']}/nickname", json={"nickname": "mine"}).status_code == 401
    assert client.get("/groups", headers=admin).json()[0]["nickname"] == "sfcc"


@pytest.mark.parametrize(("bad", "fragment"), [("a", "characters"), ("bad--name", "hyphens"), ("login", "reserved")])
def test_invalid_nickname_is_a_400_with_the_reason(client, bad, fragment):
    admin, _member, group = _setup(client, f"bad{len(bad)}")
    res = client.put(f"/groups/{group['id']}/nickname", json={"nickname": bad}, headers=admin)
    assert res.status_code == 400
    assert fragment in res.json()["detail"]


def test_nickname_is_unique_case_insensitively(client):
    _admin, _member, _group = _setup(client, "uniq-a", nickname="sfcc")
    other_admin = _register_and_login(client, "uniq-b@example.com")
    other = client.post("/groups", json={"name": "Other"}, headers=other_admin).json()
    for attempt in ("sfcc", "SFCC", " Sfcc "):
        res = client.put(f"/groups/{other['id']}/nickname", json={"nickname": attempt}, headers=other_admin)
        assert res.status_code == 409
        assert res.json()["detail"] == "That nickname is taken"


def test_resetting_your_own_nickname_is_not_a_conflict(client):
    admin, _member, group = _setup(client, "same")
    res = client.put(f"/groups/{group['id']}/nickname", json={"nickname": "SFCC"}, headers=admin)
    assert res.status_code == 200
    assert res.json()["nickname"] == "sfcc"


@pytest.mark.parametrize("cleared", [None, "", "  "])
def test_clearing_the_nickname_frees_it(client, cleared):
    admin, _member, group = _setup(client, "clear")
    res = client.put(f"/groups/{group['id']}/nickname", json={"nickname": cleared}, headers=admin)
    assert res.status_code == 200
    assert res.json()["nickname"] is None
    assert client.get("/nicknames/sfcc/public").status_code == 404

    other_admin = _register_and_login(client, "clear-b@example.com")
    other = client.post("/groups", json={"name": "Other"}, headers=other_admin).json()
    assert client.put(f"/groups/{other['id']}/nickname", json={"nickname": "sfcc"}, headers=other_admin).status_code == 200


# --- Unauthenticated lookup: never a join code, id, or member data ---


def test_public_lookup_returns_only_name_and_password_flag(client):
    admin, _member, group = _setup(client, "pub", password="s3cret")
    res = client.get("/nicknames/SFCC/public")
    assert res.status_code == 200
    assert res.json() == {
        "group_name": "San Francisco City Chorus",
        "nickname": "sfcc",
        "guest_password_required": True,
    }
    assert group["join_code"] not in res.text
    assert group["id"] not in res.text
    assert "example.com" not in res.text


def test_public_lookup_of_a_no_password_group_leaks_nothing_either(client):
    _admin, _member, group = _setup(client, "pubnp")
    res = client.get("/nicknames/sfcc/public")
    assert res.json()["guest_password_required"] is False
    assert group["join_code"] not in res.text
    assert group["id"] not in res.text


def test_unknown_nickname_is_a_404_everywhere(client):
    headers = _register_and_login(client, "unknown@example.com")
    assert client.get("/nicknames/nope/public").status_code == 404
    assert client.post("/nicknames/nope/guest-auth", json={"password": "x"}).status_code == 404
    assert client.post("/nicknames/nope/guest-resume", json={"tokens": []}).status_code == 404
    assert client.get("/nicknames/nope/membership", headers=headers).status_code == 404
    assert client.get("/nicknames/nope/pieces/anything", headers=headers).status_code == 404


def test_member_routes_require_a_session(client):
    _setup(client, "sess")
    assert client.get("/nicknames/sfcc/membership").status_code == 401
    assert client.get("/nicknames/sfcc/pieces/x").status_code == 401


# --- Guest password path ---


def test_right_password_grants_guest_access(client):
    _admin, _member, group = _setup(client, "pw", password="s3cret")
    res = client.post("/nicknames/sfcc/guest-auth", json={"password": "s3cret"})
    assert res.status_code == 200
    body = res.json()
    assert body["join_code"] == group["join_code"]
    assert body["token"]
    # The token is the real guest credential: the join-code auth route's
    # sibling routes accept the code it came with.
    assert client.get(f"/guest/{body['join_code']}").status_code == 200


@pytest.mark.parametrize("payload", [{"password": "wrong"}, {"password": ""}, {"password": None}, {}])
def test_wrong_or_missing_password_is_a_401_with_nothing_in_it(client, payload):
    _admin, _member, group = _setup(client, "pwbad", password="s3cret")
    res = client.post("/nicknames/sfcc/guest-auth", json=payload)
    assert res.status_code == 401
    assert group["join_code"] not in res.text
    assert group["id"] not in res.text


def test_password_attempts_are_rate_limited(client):
    _setup(client, "pwrl", password="s3cret")
    rate_limit._hits.clear()
    for _ in range(rate_limit._GUEST_PASSWORD_MAX_PER_WINDOW):
        assert client.post("/nicknames/sfcc/guest-auth", json={"password": "guess"}).status_code == 401
    throttled = client.post("/nicknames/sfcc/guest-auth", json={"password": "s3cret"})
    assert throttled.status_code == 429


def test_public_lookup_shares_the_guest_rate_limit(client):
    _setup(client, "pubrl")
    rate_limit._hits.clear()
    for _ in range(rate_limit._MAX_REQUESTS_PER_WINDOW):
        client.get("/nicknames/sfcc/public")
    assert client.get("/nicknames/sfcc/public").status_code == 429


# --- No-password path: the nickname is never a way in ---


@pytest.mark.parametrize("payload", [{}, {"password": None}, {"password": ""}, {"password": "anything"}])
def test_no_password_group_never_grants_access_by_password(client, payload):
    _admin, _member, group = _setup(client, "np")
    res = client.post("/nicknames/sfcc/guest-auth", json=payload)
    assert res.status_code == 403
    assert group["join_code"] not in res.text
    assert "token" not in res.json()


def test_no_password_group_never_grants_access_by_resume_either(client):
    _admin, _member, group = _setup(client, "npres")
    # Even a genuine guest token for this very group doesn't open the
    # nickname door: without a password there's nothing the token proves.
    res = client.post("/nicknames/sfcc/guest-resume", json={"tokens": [create_guest_token(group["id"])]})
    assert res.status_code == 403
    assert group["join_code"] not in res.text


def test_removing_the_password_closes_the_nickname_door(client):
    admin, _member, group = _setup(client, "npclose", password="s3cret")
    assert client.post("/nicknames/sfcc/guest-auth", json={"password": "s3cret"}).status_code == 200
    client.put(f"/groups/{group['id']}/guest-settings", json={"guest_password": None}, headers=admin)
    assert client.post("/nicknames/sfcc/guest-auth", json={"password": "s3cret"}).status_code == 403


# --- Guest resume (returning guest) ---


def test_resume_accepts_a_token_for_this_group_only(client):
    _admin, _member, group = _setup(client, "res", password="s3cret")
    other_admin = _register_and_login(client, "res-other@example.com")
    other = client.post("/groups", json={"name": "Other", "guest_password": "x"}, headers=other_admin).json()

    good = client.post(
        "/nicknames/sfcc/guest-resume",
        json={"tokens": ["garbage", create_guest_token(other["id"]), create_guest_token(group["id"])]},
    )
    assert good.status_code == 200
    assert good.json()["join_code"] == group["join_code"]
    assert good.json()["token"] is None

    for tokens in ([], ["garbage"], [create_guest_token(other["id"])]):
        res = client.post("/nicknames/sfcc/guest-resume", json={"tokens": tokens})
        assert res.status_code == 401
        assert group["join_code"] not in res.text


def test_resume_rejects_a_member_access_token(client):
    admin, _member, _group = _setup(client, "resmem", password="s3cret")
    member_token = admin["Authorization"].split(" ", 1)[1]
    assert client.post("/nicknames/sfcc/guest-resume", json={"tokens": [member_token]}).status_code == 401


# --- Membership lookup ---


def test_membership_returns_group_id_for_members_and_admins_only(client):
    admin, member, group = _setup(client, "mem")
    outsider = _register_and_login(client, "mem-outsider@example.com")
    for headers in (admin, member):
        res = client.get("/nicknames/sfcc/membership", headers=headers)
        assert res.status_code == 200
        assert res.json() == {"group_id": group["id"]}
    res = client.get("/nicknames/sfcc/membership", headers=outsider)
    assert res.status_code == 404
    assert group["id"] not in res.text


# --- Piece slugs through the API ---


def test_group_pieces_get_slugs_with_collisions_and_reserved_names(client):
    admin, _member, group = _setup(client, "slug")
    titles = ["Der Abend", "Der Abend", "der abend!", "Homework", "Carpool", "About", "Weekly Notes", "Fauré: Les Djinns"]
    slugs = [_upload(client, admin, group["id"], t, distribute=False)["slug"] for t in titles]
    assert slugs == [
        "der-abend",
        "der-abend-2",
        "der-abend-3",
        "homework-2",
        "carpool-2",
        "about-2",
        "weekly-notes-2",
        "faure-les-djinns",
    ]


def test_slugs_are_per_group(client):
    admin, _member, group = _setup(client, "pergroup")
    other = client.post("/groups", json={"name": "Other"}, headers=admin).json()
    assert _upload(client, admin, group["id"], "Der Abend")["slug"] == "der-abend"
    assert _upload(client, admin, other["id"], "Der Abend")["slug"] == "der-abend"


def test_personal_pieces_get_no_slug(client):
    headers = _register_and_login(client, "personal@example.com")
    upload = client.post(
        "/library/pieces",
        data={"title": "Der Abend", "owner_type": "user"},
        files={"pdf_file": ("piece.pdf", io.BytesIO(b"%PDF-1.4 fake"), "application/pdf")},
        headers=headers,
    ).json()
    assert upload["piece"]["slug"] is None


def test_slug_is_stable_across_a_rename_and_shows_in_the_library(client):
    admin, member, group = _setup(client, "rename")
    piece = _upload(client, admin, group["id"], "Der Abend")
    res = client.patch(f"/library/pieces/{piece['id']}", json={"title": "Evening Song"}, headers=admin)
    assert res.status_code == 200
    assert res.json()["title"] == "Evening Song"
    assert res.json()["slug"] == "der-abend"
    assert client.get("/nicknames/sfcc/pieces/der-abend", headers=member).json()["piece_id"] == piece["id"]
    entry = next(e for e in client.get("/library/pieces", headers=member).json() if e["piece_id"] == piece["id"])
    assert entry["slug"] == "der-abend"
    # A new piece with the old title can't take the old slug back.
    assert _upload(client, admin, group["id"], "Der Abend")["slug"] == "der-abend-2"


def test_piece_by_slug_access_rules(client):
    admin, member, group = _setup(client, "pbs")
    outsider = _register_and_login(client, "pbs-outsider@example.com")
    piece = _upload(client, admin, group["id"], "Der Abend")

    for headers in (admin, member):
        res = client.get("/nicknames/SFCC/pieces/DER-ABEND", headers=headers)
        assert res.status_code == 200
        assert res.json() == {"group_id": group["id"], "piece_id": piece["id"]}
    res = client.get("/nicknames/sfcc/pieces/der-abend", headers=outsider)
    assert res.status_code == 404
    assert piece["id"] not in res.text
    assert client.get("/nicknames/sfcc/pieces/no-such-piece", headers=member).status_code == 404


def test_archived_piece_by_slug_is_admin_only(client):
    admin, member, group = _setup(client, "arch")
    piece = _upload(client, admin, group["id"], "Der Abend")
    client.post(f"/library/pieces/{piece['id']}/archive", headers=admin)
    assert client.get("/nicknames/sfcc/pieces/der-abend", headers=member).status_code == 404
    assert client.get("/nicknames/sfcc/pieces/der-abend", headers=admin).json()["piece_id"] == piece["id"]


def test_guest_piece_slug_resolves_only_distributed_unarchived_pieces(client):
    admin, _member, group = _setup(client, "gp", password="s3cret")
    live = _upload(client, admin, group["id"], "Der Abend")
    _upload(client, admin, group["id"], "Draft Only", distribute=False)
    archived = _upload(client, admin, group["id"], "Old Song")
    client.post(f"/library/pieces/{archived['id']}/archive", headers=admin)

    def piece_id_for(slug):
        res = client.post("/nicknames/sfcc/guest-auth", json={"password": "s3cret", "piece_slug": slug})
        assert res.status_code == 200
        return res.json()["piece_id"]

    assert piece_id_for("der-abend") == live["id"]
    assert piece_id_for("draft-only") is None
    assert piece_id_for("old-song") is None
    assert piece_id_for("carpool") is None
    assert piece_id_for("nope") is None

    resumed = client.post(
        "/nicknames/sfcc/guest-resume",
        json={"tokens": [create_guest_token(group["id"])], "piece_slug": "der-abend"},
    )
    assert resumed.json()["piece_id"] == live["id"]


def test_guest_piece_slug_never_resolves_without_the_password(client):
    admin, _member, group = _setup(client, "gpnp", password="s3cret")
    piece = _upload(client, admin, group["id"], "Der Abend")
    res = client.post("/nicknames/sfcc/guest-auth", json={"password": "wrong", "piece_slug": "der-abend"})
    assert res.status_code == 401
    assert piece["id"] not in res.text


# --- Migration backfill ---


def _load_migration():
    spec = importlib.util.spec_from_file_location("clean_urls_migration", MIGRATION_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migration_frozen_copy_matches_the_service():
    migration = _load_migration()
    assert migration.RESERVED_PIECE_SLUGS == clean_urls.RESERVED_PIECE_SLUGS
    assert migration.PIECE_SLUG_MAX_LENGTH == clean_urls.PIECE_SLUG_MAX_LENGTH
    for title in ["Der Abend", "Fauré: Les Djinns", "!!!", "a" * 80, "Homework", "Ærø"]:
        assert migration.slugify(title) == clean_urls.slugify(title)
    assert migration.pick_unique_slug("carpool", {"carpool-2"}) == clean_urls.pick_unique_slug("carpool", {"carpool-2"})


# (id, owner_type, owner_id, title, created_at, slug)
_SEED = [
    ("p1", "group", "g1", "Der Abend", "2026-01-01 00:00:00", None),
    ("p2", "group", "g1", "Der Abend", "2026-01-02 00:00:00", None),
    ("p0", "group", "g1", "Der Abend", "2026-01-02 00:00:00", None),  # same time as p2: id breaks the tie
    ("p3", "group", "g1", "Homework", "2026-01-03 00:00:00", None),
    ("p4", "group", "g1", "Fauré: Les Djinns", "2026-01-04 00:00:00", None),
    ("p5", "group", "g2", "Der Abend", "2026-01-05 00:00:00", None),
    ("p6", "group", "g2", "Carpool", "2026-01-06 00:00:00", None),
    ("p7", "group", "g2", "Kept", "2026-01-07 00:00:00", "kept-slug"),
    ("p8", "group", "g2", "Kept Slug", "2026-01-08 00:00:00", None),
    ("p9", "user", "u1", "Der Abend", "2026-01-09 00:00:00", None),
]
_EXPECTED = {
    "p1": "der-abend",
    "p0": "der-abend-2",
    "p2": "der-abend-3",
    "p3": "homework-2",
    "p4": "faure-les-djinns",
    "p5": "der-abend",
    "p6": "carpool-2",
    "p7": "kept-slug",
    "p8": "kept-slug-2",
    "p9": None,
}


def _backfilled(rows):
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    with engine.begin() as conn:
        for piece_id, owner_type, owner_id, title, created_at, slug in rows:
            conn.execute(
                text(
                    "INSERT INTO pieces (id, title, owner_type, owner_id, created_at, slug) "
                    "VALUES (:id, :title, :owner_type, :owner_id, :created_at, :slug)"
                ),
                {"id": piece_id, "title": title, "owner_type": owner_type, "owner_id": owner_id, "created_at": created_at, "slug": slug},
            )
        _load_migration().backfill_piece_slugs(conn)
        result = dict(conn.execute(text("SELECT id, slug FROM pieces")).fetchall())
    engine.dispose()
    return result


def test_backfill_assigns_expected_slugs():
    assert _backfilled(_SEED) == _EXPECTED


def test_backfill_is_deterministic_regardless_of_insert_order():
    assert _backfilled(list(reversed(_SEED))) == _EXPECTED
    assert _backfilled(_SEED[3:] + _SEED[:3]) == _EXPECTED


def test_backfill_is_idempotent():
    engine_rows = [(*row[:5], _EXPECTED[row[0]]) for row in _SEED]
    assert _backfilled(engine_rows) == _EXPECTED
