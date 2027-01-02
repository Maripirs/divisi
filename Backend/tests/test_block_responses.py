"""Answers to the blocks of custom pages: the generic routes, who sees what,
limits, what an admin's edits do to them, and what happens to them when the
people or the page go away. Real simultaneous requests need Postgres: here
only the rules themselves are covered."""

import json

import pytest
from sqlalchemy import text

from app.blocks.base import BlockConfig, BlockHandler, ResponseRules, totals
from app.blocks.registry import BLOCK_TYPES
from app.core import rate_limit
from app.db.models import BlockResponse, PageBlock, User
from app.services.accounts import has_activity
from app.services.participants import merge_participant
from tests.choir_helpers import Choir, login


@pytest.fixture(autouse=True)
def _reset_rate_limit():
    rate_limit._hits.clear()
    yield
    rate_limit._hits.clear()


@pytest.fixture()
def choir(client, db_session):
    db_session.execute(text("PRAGMA foreign_keys=ON"))
    return Choir(client, "sfcc")


def signup(*items, title=""):
    """Items as `(id, text, limit)`."""
    return {"title": title, "items": [{"id": i, "text": t, "limit": n} for i, t, n in items]}


def poll(*options, multiple=False, question="Which day?"):
    return {"question": question, "multiple": multiple, "options": [{"id": o, "text": o} for o in options]}


class Asked:
    """A page open to everyone with one block people can answer."""

    def __init__(self, choir, type_, config, audience="everyone"):
        self.choir, self.client = choir, choir.client
        self.page = choir.page(audience=audience)
        res = choir.add(self.page, type_, config)
        assert res.status_code == 201, res.text
        self.block = res.json()

    def url(self, item, guest=False):
        root = f"/guest/{self.choir.code}/custom-pages" if guest else self.choir.url
        return f"{root}/{self.page['id']}/blocks/{self.block['id']}/items/{item}/response"

    def answer(self, item, headers, value=None):
        return self.client.put(self.url(item), json={"value": value or {}}, headers=headers)

    def withdraw(self, item, headers):
        return self.client.delete(self.url(item), headers=headers)

    def remove(self, response_id, headers):
        url = f"{self.choir.url}/{self.page['id']}/blocks/{self.block['id']}/responses/{response_id}"
        return self.client.delete(url, headers=headers)

    def seen_by(self, headers):
        return next(b for b in self.choir.pages(headers)[0]["blocks"] if b["id"] == self.block["id"])["responses"]

    def update(self, config, **extra):
        return self.choir.update(self.page, self.block, config, **extra)


class Guest:
    """One device. The cookie is carried by hand: the test client won't send
    a `secure` one over http."""

    def __init__(self, asked, name):
        self.asked, self.name, self.cookie = asked, name, None
        self.client, self.local_id = asked.client, f"device-{name}"

    def _headers(self):
        self.client.cookies.clear()
        return {"Cookie": f"divisi_participant={self.cookie}"} if self.cookie else {}

    def answer(self, item, **extra):
        body = {"local_id": self.local_id, "display_name": self.name, **extra}
        res = self.client.put(self.asked.url(item, guest=True), json=body, headers=self._headers())
        self.cookie = res.cookies.get("divisi_participant") or self.cookie
        return res

    def withdraw(self, item, **params):
        return self.client.delete(self.asked.url(item, guest=True), params=params, headers=self._headers())

    def tabs(self):
        return self.client.get(f"/guest/{self.asked.choir.code}/tabs", headers=self._headers())


def user_named(db, name):
    db.expire_all()
    return db.query(User).filter(User.name == name).one()


# --- The extension point ---


class _RatingConfig(BlockConfig):
    songs: list[str]


class _Stars(BlockConfig):
    stars: int


def test_a_new_answerable_type_needs_only_its_registry_entry(client, choir, monkeypatch):
    """With a value of its own, a limit, and the default output."""
    rating = BlockHandler(
        config=_RatingConfig,
        rules=lambda config: ResponseRules(limits=dict.fromkeys(config.songs, 2)),
        value=_Stars,
    )
    monkeypatch.setitem(BLOCK_TYPES, "rating", rating)
    asked = Asked(choir, "rating", {"songs": ["a", "b"]})
    assert asked.block["responses"] == {"counts": {}, "mine": {}}

    assert asked.answer("a", choir.member, {"stars": "many"}).status_code == 422
    assert asked.answer("a", choir.member).status_code == 422
    assert asked.answer("a", choir.member, {"stars": 3}).json()["responses"]["mine"] == {"a": {"stars": 3}}
    assert asked.answer("a", choir.member, {"stars": 5}).json()["responses"] == {
        "counts": {"a": 1},
        "mine": {"a": {"stars": 5}},
    }
    guest = Guest(asked, "Gus")
    assert guest.answer("a", value={"stars": 1}).json()["responses"]["counts"] == {"a": 2}
    assert asked.answer("a", choir.admin, {"stars": 1}).status_code == 409
    assert guest.tabs().json()["custom_pages"][0]["blocks"][0]["responses"]["mine"] == {"a": {"stars": 1}}
    assert asked.seen_by(choir.admin) == {"counts": {"a": 2}, "mine": {}}
    # An admin can't take answers off a type that doesn't say so.
    response_id = "anything"
    assert asked.remove(response_id, choir.admin).status_code == 403

    assert asked.update({"songs": ["b"]}).status_code == 409
    res = asked.update({"songs": ["b"]}, remove_responses=2)
    assert res.json()["responses"] == {"counts": {}, "mine": {}}


def test_the_default_output_names_nobody():
    assert BlockHandler(config=BlockConfig).responses is totals


@pytest.mark.parametrize("type_", ["text", "checklist"])
def test_types_without_rules_take_no_answers(client, choir, type_):
    config = {"text": "Hi"} if type_ == "text" else {"items": [{"id": "a", "text": "A"}]}
    asked = Asked(choir, type_, config)
    assert (asked.block["responses"], asked.block["response_count"]) == (None, 0)
    assert asked.answer("a", choir.member).status_code == 404
    assert Guest(asked, "Gus").answer("a").status_code == 404


def test_an_unknown_type_keeps_its_answers_to_itself(client, choir, db_session):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    asked.answer("a", choir.member)
    db_session.query(PageBlock).update({"type": "hologram"})
    db_session.commit()
    block = choir.pages()[0]["blocks"][0]
    assert (block["config"], block["responses"], block["response_count"]) == ({}, None, 1)
    assert asked.answer("a", choir.admin).status_code == 404
    url = f"{choir.url}/{asked.page['id']}/blocks/{asked.block['id']}"
    assert client.delete(url, headers=choir.admin).status_code == 409
    assert client.delete(url, params={"remove_responses": 1}, headers=choir.admin).status_code == 204


# --- Sign-up ---


def test_sign_up_shows_names_to_everyone_and_ids_to_admins(client, choir):
    asked = Asked(choir, "signup", signup(("a", "Salad", 2), ("b", "Drinks", None)))
    ben = choir.new_member("Ben")
    res = asked.answer("a", ben)
    assert res.json()["responses"] == {"counts": {"a": 1}, "mine": {"a": {}}, "people": {"a": [{"name": "Ben"}]}}
    assert res.json()["response_count"] == 1
    guest = Guest(asked, "Gus")
    assert guest.answer("a").json()["responses"]["people"]["a"] == [{"name": "Ben"}, {"name": "Gus"}]
    for body in (client.get(choir.url, headers=choir.member).text, guest.tabs().text):
        assert "@" not in body
        assert "user_id" not in body
    rows = asked.seen_by(choir.admin)["people"]["a"]
    assert [r["name"] for r in rows] == ["Ben", "Gus"] and all(r["id"] for r in rows)
    assert "@" not in client.get(choir.url, headers=choir.admin).text


def test_a_full_item_refuses_and_sends_the_block_back(client, choir):
    asked = Asked(choir, "signup", signup(("a", "Salad", 1), ("b", "Drinks", None)))
    ben = choir.new_member("Ben")
    asked.answer("a", ben)
    res = asked.answer("a", choir.member)
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "item_full"
    assert res.json()["detail"]["block"]["responses"]["people"] == {"a": [{"name": "Ben"}]}
    # Whoever is in stays in when they press twice, and frees the place once.
    assert asked.answer("a", ben).status_code == 200
    for _ in range(2):
        assert asked.withdraw("a", ben).json()["responses"]["counts"] == {}
    assert asked.answer("a", choir.member).status_code == 200


def test_a_refused_guest_leaves_no_trace(client, choir, db_session):
    asked = Asked(choir, "signup", signup(("a", "Salad", 1)))
    asked.answer("a", choir.member)
    before = db_session.query(User).count()
    assert Guest(asked, "Gus").answer("a").status_code == 409
    assert Guest(asked, "Gus").answer("nope").status_code == 404
    db_session.expire_all()
    assert db_session.query(User).count() == before


def test_only_admins_remove_someone_else(client, choir):
    asked = Asked(choir, "signup", signup(("a", "Salad", None)))
    asked.answer("a", choir.member)
    guest = Guest(asked, "Gus")
    guest.answer("a")
    first, second = (r["id"] for r in asked.seen_by(choir.admin)["people"]["a"])
    assert asked.remove(first, choir.member).status_code == 403
    assert asked.remove(first, {}).status_code == 401
    assert asked.remove(second, choir.admin).json()["responses"]["counts"] == {"a": 1}
    assert asked.remove(second, choir.admin).status_code == 404
    # Withdrawing only ever touches your own.
    asked.withdraw("a", choir.admin)
    assert asked.seen_by(choir.member)["counts"] == {"a": 1}


@pytest.mark.parametrize(
    ("config", "reason"),
    [
        (signup(), "at least one"),
        (signup(("a", " ", 2)), "at least one"),
        (signup(("a", "A", 0)), "between 1 and"),
        (signup(("a", "A", 1000)), "between 1 and"),
        (signup(("a", "A", "2")), "limit"),
        (signup(("a", "A", True)), "limit"),
        (signup(("a", "A", None), ("a", "B", None)), "same id"),
        (signup(("a", "x" * 201, None)), "200"),
        (signup(*((f"i{n}", "x", None) for n in range(51))), "50"),
        (signup(("a", "A", None), title="x" * 121), "120"),
    ],
)
def test_bad_sign_ups_are_refused(client, choir, config, reason):
    res = choir.add(choir.page(), "signup", config)
    assert res.status_code == 422
    assert reason in res.json()["detail"]


# --- Poll ---


def test_single_choice_moves_the_vote(client, choir):
    asked = Asked(choir, "poll", poll("sat", "sun"))
    asked.answer("sat", choir.member)
    res = asked.answer("sun", choir.member)
    assert res.json()["responses"] == {"counts": {"sun": 1}, "mine": {"sun": {}}}
    assert asked.withdraw("sun", choir.member).json()["responses"] == {"counts": {}, "mine": {}}


def test_multiple_choice_adds_votes(client, choir):
    asked = Asked(choir, "poll", poll("sat", "sun", "mon", multiple=True))
    asked.answer("sat", choir.member)
    assert asked.answer("sun", choir.member).json()["responses"]["counts"] == {"sat": 1, "sun": 1}
    assert asked.withdraw("sat", choir.member).json()["responses"]["counts"] == {"sun": 1}


def test_only_admins_ever_learn_who_voted(client, choir, db_session):
    """On the raw bytes of everything a non-admin can get back."""
    asked = Asked(choir, "poll", poll("sat", "sun"))
    ben = choir.new_member("Benjamin")
    asked.answer("sat", ben)
    gus = Guest(asked, "Gustav")
    gus.answer("sat")
    asked.answer("sun", choir.admin)
    hanna = Guest(asked, "Hanna")
    no_cookie = Guest(asked, "Nobody")
    ids = [row.id for row in db_session.query(BlockResponse)]
    voters = [db_session.query(User).filter(User.name == n).one() for n in ("Benjamin", "Gustav")]

    replies = [
        client.get(choir.url, headers=choir.member),
        asked.answer("sat", choir.member),
        asked.withdraw("sat", choir.member),
        no_cookie.tabs(),
        hanna.answer("sun"),
        hanna.tabs(),
        hanna.withdraw("sun"),
        asked.answer("nope", choir.member),
        asked.remove(ids[0], choir.member),
    ]
    assert [r.status_code for r in replies] == [200] * 7 + [404, 403]
    for reply in replies:
        for secret in ["people", *ids, *(s for v in voters for s in (v.id, v.name, v.email))]:
            assert secret not in reply.text, (secret, reply.request.url)
    assert hanna.tabs().json()["custom_pages"][0]["blocks"][0]["responses"]["counts"] == {"sat": 2, "sun": 1}

    seen = client.get(choir.url, headers=choir.admin)
    names = json.loads(seen.text)[0]["blocks"][0]["responses"]["people"]
    assert [p["name"] for p in names["sat"]] == ["Benjamin", "Gustav"]
    assert "@" not in seen.text
    assert asked.remove(ids[0], choir.admin).status_code == 403


def test_an_admins_cookie_on_the_guest_path_is_no_admin(client, choir, db_session):
    """A participant row can become a real account, admin rights and all."""
    asked = Asked(choir, "poll", poll("sat", "sun"))
    asked.answer("sat", choir.member)
    guest = Guest(asked, "Gus")
    guest.answer("sun")
    gus = user_named(db_session, "Gus")
    gus.is_anonymous = False
    db_session.commit()
    res = client.put(f"/groups/{choir.id}/members/{gus.id}/role", json={"role": "admin"}, headers=choir.admin)
    assert res.status_code == 200
    for reply in (guest.tabs(), guest.answer("sat"), guest.withdraw("sat")):
        assert reply.status_code == 200 and "people" not in reply.text


@pytest.mark.parametrize(
    ("config", "reason"),
    [
        (poll("a"), "two options"),
        ({**poll("a", "b"), "options": [{"id": "a", "text": "A"}, {"id": "b", "text": " "}]}, "two options"),
        (poll("a", "a"), "same id"),
        (poll("a", "b", question="  "), "question"),
        (poll("a", "b", question="x" * 201), "200"),
        (poll(*(f"o{n}" for n in range(21))), "20"),
    ],
)
def test_bad_polls_are_refused(client, choir, config, reason):
    res = choir.add(choir.page(), "poll", config)
    assert res.status_code == 422
    assert reason in res.json()["detail"]


# --- Who may answer, and where ---


def test_ids_from_elsewhere_lead_nowhere(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    twin = Asked(choir, "signup", signup(("z", "Z", None)))
    other = Asked(Choir(client, "other"), "signup", signup(("a", "A", None)))
    asked.answer("a", choir.member)
    response_id = asked.seen_by(choir.admin)["people"]["a"][0]["id"]
    guest = Guest(asked, "Gus")

    def block_url(root, page, block):
        return f"{root}/{page.page['id']}/blocks/{block.block['id']}"

    guest_root = f"/guest/{choir.code}/custom-pages"
    # Another page's block, another group's page, an item that isn't there.
    for root, headers in ((choir.url, choir.admin), (guest_root, {})):
        for page, block, item in ((twin, asked, "a"), (other, other, "a"), (asked, other, "a"), (asked, asked, "z")):
            url = f"{block_url(root, page, block)}/items/{item}/response"
            assert client.put(url, json={"local_id": "x"}, headers=headers).status_code in (404, 422), url
    assert guest.answer("a").status_code == 200
    # An admin elsewhere, through their own group and through this one.
    url = f"{block_url(other.choir.url, other, other)}/responses/{response_id}"
    assert client.delete(url, headers=other.choir.admin).status_code == 404
    assert asked.remove(response_id, other.choir.admin).status_code == 403
    assert client.delete(
        f"{block_url(choir.url, twin, twin)}/responses/{response_id}", headers=choir.admin
    ).status_code == 404
    assert asked.seen_by(choir.member)["counts"] == {"a": 2}


def test_outsiders_cannot_answer(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    assert asked.answer("a", login(client, "outsider@example.com")).status_code == 403
    assert asked.answer("a", {}).status_code == 401
    assert asked.withdraw("a", {}).status_code == 401


def test_guests_need_the_page_open_to_everyone(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    page_url = f"{choir.url}/{asked.page['id']}"
    guest = Guest(asked, "Gus")
    guest.answer("a")
    client.patch(page_url, json={"audience": "members"}, headers=choir.admin)
    assert guest.answer("a").status_code == 404
    assert guest.withdraw("a").status_code == 404
    assert guest.tabs().json()["custom_pages"] == []
    assert asked.answer("a", choir.member).status_code == 200
    assert client.delete(page_url, params={"remove_responses": 2}, headers=choir.admin).status_code == 204
    assert guest.answer("a").status_code == 404


def test_a_page_can_ask_guests_for_an_account(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    client.patch(f"{choir.url}/{asked.page['id']}", json={"min_identity": "saved"}, headers=choir.admin)
    res = Guest(asked, "Gus").answer("a")
    assert res.status_code == 403 and res.json()["detail"].startswith("SAVE_REQUIRED:")
    assert asked.answer("a", choir.member).status_code == 200


def test_a_guest_is_the_same_person_across_lost_cookies_and_devices(client, choir, db_session):
    asked = Asked(choir, "signup", signup(("a", "A", None), ("b", "B", None)))
    guest = Guest(asked, "Gus")
    guest.answer("a")
    guest.cookie = None
    # `local_id` alone still finds them.
    assert guest.answer("b").json()["responses"]["mine"] == {"a": {}, "b": {}}
    guest.cookie = None
    assert guest.withdraw("b").status_code == 401
    assert guest.withdraw("b", local_id=guest.local_id).json()["responses"]["mine"] == {"a": {}}

    # A new phone, same name: "that's me" from the name match.
    phone = Guest(asked, "Gus")
    phone.local_id = "phone"
    match = client.get(f"/guest/{choir.code}/name-matches", params={"name": "gus"}).json()[0]
    assert phone.answer("b", claim_user_id="someone-else").status_code == 400
    assert phone.answer("b", claim_user_id=match["user_id"]).json()["responses"]["mine"] == {"a": {}, "b": {}}
    assert user_named(db_session, "Gus").id == match["user_id"]


def test_reading_pages_costs_the_same_however_many_answers(client, choir, db_engine):
    from sqlalchemy import event

    statements = []
    event.listen(db_engine, "before_cursor_execute", lambda *args: statements.append(args[2]))

    def cost():
        statements.clear()
        choir.pages(choir.member)
        return len(statements)

    asked = Asked(choir, "signup", signup(("a", "A", None)))
    before = cost()
    for n in range(3):
        another = Asked(choir, "poll", poll("x", "y"))
        another.answer("x", choir.member)
        asked.answer("a", choir.new_member(f"m{n}"))
    assert cost() == before


# --- An admin's edits ---


def test_rewording_and_reordering_keep_the_answers(client, choir):
    asked = Asked(choir, "signup", signup(("a", "Salad", 3), ("b", "Drinks", None)))
    asked.answer("a", choir.member)
    res = asked.update(signup(("b", "Drinks", None), ("a", "Green salad", None)))
    assert res.status_code == 200
    assert res.json()["responses"]["counts"] == {"a": 1}


def test_removing_an_answered_item_needs_the_right_number(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", None), ("b", "B", None)))
    asked.answer("a", choir.member)
    asked.answer("b", choir.member)
    without_a = signup(("b", "B", None))
    res = asked.update(without_a)
    assert res.status_code == 409 and res.json()["detail"].startswith("CONFIRM_RESPONSES:1:")
    # One more arrives while the admin is being asked.
    Guest(asked, "Gus").answer("a")
    assert asked.update(without_a, remove_responses=1).json()["detail"].startswith("CONFIRM_RESPONSES:2:")
    assert asked.seen_by(choir.member)["counts"] == {"a": 2, "b": 1}
    res = asked.update(without_a, remove_responses=2)
    assert res.status_code == 200 and res.json()["responses"]["counts"] == {"b": 1}


def test_a_lower_limit_keeps_people(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", 3)))
    asked.answer("a", choir.member)
    Guest(asked, "Gus").answer("a")
    assert asked.update(signup(("a", "A", 1))).json()["responses"]["counts"] == {"a": 2}
    assert asked.answer("a", choir.admin).status_code == 409
    asked.withdraw("a", choir.member)
    assert asked.answer("a", choir.admin).status_code == 409


def test_a_poll_stays_multiple_while_someone_has_several_votes(client, choir):
    asked = Asked(choir, "poll", poll("sat", "sun", "mon", multiple=True))
    asked.answer("sat", choir.member)
    asked.answer("sun", choir.member)
    asked.answer("sun", choir.admin)
    res = asked.update(poll("sat", "sun", "mon"))
    assert res.status_code == 409 and res.json()["detail"].startswith("SEVERAL_ANSWERS:1:")
    assert asked.seen_by(choir.member)["counts"] == {"sat": 1, "sun": 2}
    asked.withdraw("sat", choir.member)
    assert asked.update(poll("sat", "sun", "mon")).status_code == 200
    assert asked.answer("mon", choir.member).json()["responses"]["counts"] == {"sun": 1, "mon": 1}


def test_deleting_a_block_or_page_with_answers_asks_first(client, choir, db_session):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    second = choir.add(asked.page, "poll", poll("x", "y")).json()
    asked.answer("a", choir.member)
    page_url = f"{choir.url}/{asked.page['id']}"
    client.put(f"{page_url}/blocks/{second['id']}/items/x/response", json={}, headers=choir.member)
    for url, count in ((f"{page_url}/blocks/{second['id']}", 1), (page_url, 2)):
        res = client.delete(url, headers=choir.admin)
        assert res.status_code == 409 and res.json()["detail"].startswith(f"CONFIRM_RESPONSES:{count}:")
    assert client.delete(page_url, params={"remove_responses": -1}, headers=choir.admin).status_code == 422
    params = {"remove_responses": 1}
    assert client.delete(f"{page_url}/blocks/{second['id']}", params=params, headers=choir.admin).status_code == 204
    assert client.delete(page_url, params=params, headers=choir.admin).status_code == 204
    assert db_session.query(BlockResponse).count() == 0


# --- People coming together and going away ---


def test_merging_keeps_one_answer_where_only_one_fits(client, choir, db_session):
    asked = Asked(choir, "signup", signup(("a", "A", 2), ("b", "B", None)))
    guest = Guest(asked, "Gus")
    ana_login = choir.new_member("Ana")
    asked.answer("a", ana_login)
    guest.answer("a")
    guest.answer("b")
    votes = {}
    for kind in (False, True):
        ballot = votes[kind] = Asked(choir, "poll", poll("x", "y", "z", multiple=kind))
        ballot.answer("x", ana_login)
        voter = Guest(ballot, "Gus")
        voter.answer("x")
        voter.answer("y")
    unanswered = Asked(choir, "poll", poll("x", "y"))
    Guest(unanswered, "Gus").answer("y")

    gus = user_named(db_session, "Gus")
    ana = user_named(db_session, "Ana")
    res = client.post(
        f"/groups/{choir.id}/members/{gus.id}/merge", json={"target_user_id": ana.id}, headers=choir.admin
    )
    assert res.status_code == 200, res.text
    blocks = {p["id"]: p["blocks"][0]["responses"] for p in choir.pages(ana_login)}
    assert blocks[asked.page["id"]] == {
        "counts": {"a": 1, "b": 1},
        "mine": {"a": {}, "b": {}},
        "people": {"a": [{"name": "Ana"}], "b": [{"name": "Ana"}]},
    }
    assert blocks[votes[False].page["id"]]["counts"] == {"x": 1}
    assert blocks[votes[True].page["id"]]["counts"] == {"x": 1, "y": 1}
    assert blocks[unanswered.page["id"]] == {"counts": {"y": 1}, "mine": {"y": {}}}


def test_a_merge_gets_past_a_type_it_does_not_know(client, choir, db_session):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    asked.answer("a", choir.member)
    Guest(asked, "Gus").answer("a")
    db_session.query(PageBlock).update({"type": "hologram"})
    db_session.commit()
    gus = user_named(db_session, "Gus")
    member = db_session.query(User).filter(User.email == "sfcc-member@example.com").one()
    merge_participant(db_session, gus, member)
    db_session.commit()
    assert [r.user_id for r in db_session.query(BlockResponse)] == [member.id]


def test_signing_in_brings_a_guests_answers_along(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    guest = Guest(asked, "Gus")
    guest.answer("a")
    headers = {**choir.member, **guest._headers()}
    res = client.post("/auth/claim-participant", headers=headers)
    assert (res.json()["merged"], res.json()["block_responses"]) == (True, 1)
    assert asked.seen_by(choir.member)["mine"] == {"a": {}}


def test_an_account_takes_its_answers_with_it(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", 1)))
    asked.answer("a", choir.member)
    assert client.request("DELETE", "/auth/me", headers=choir.member, json={"password": "hunter22"}).status_code in (200, 204)
    assert asked.seen_by(choir.admin)["counts"] == {}


def test_a_guest_who_answered_is_active(client, choir, db_session):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    guest = Guest(asked, "Gus")
    guest.answer("a")
    assert has_activity(db_session, user_named(db_session, "Gus"))
    guest.withdraw("a")
    assert not has_activity(db_session, user_named(db_session, "Gus"))


def test_a_season_reset_leaves_answers_alone(client, choir):
    asked = Asked(choir, "signup", signup(("a", "A", None)))
    asked.answer("a", choir.member)
    categories = ("homework", "carpool", "weekly_notes", "responsibilities", "team_signups", "archive_pieces")
    body = {"confirm_group_name": "sfcc", **dict.fromkeys(categories, True)}
    assert client.post(f"/groups/{choir.id}/season-reset", json=body, headers=choir.admin).status_code == 200
    assert asked.seen_by(choir.member)["counts"] == {"a": 1}
