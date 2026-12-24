"""Carpool owner email notifications: recipient fallback, link choice,
HTML escaping, closed-post rejection, and release emails. `send_email` is
swapped for a recorder, so nothing here ever reaches Resend."""

import pytest

from app.core.config import get_settings
from tests.carpool_helpers import (
    _add_member,
    _driver_post,
    _make_event,
    _make_group,
    _register_and_login,
    _rider_post,
    _set_carpool_page_settings,
    _setup_driver_post,
)


@pytest.fixture()
def sent(monkeypatch):
    calls = []
    monkeypatch.setattr(
        "app.api.routes.carpool.send_email",
        lambda to, subject, html_body: calls.append({"to": to, "subject": subject, "html": html_body}),
    )
    return calls


def _base():
    return get_settings().frontend_base_url


def _guest_group(client, prefix, password=None, nickname=None):
    admin = _register_and_login(client, prefix + "-admin@example.com")
    group = client.post("/groups", json={"name": "G", "guest_password": password}, headers=admin).json()
    if nickname:
        assert client.put(f"/groups/{group['id']}/nickname", json={"nickname": nickname}, headers=admin).status_code == 200
    _set_carpool_page_settings(client, admin, group["id"], audience="everyone")
    event = _make_event(client, admin, group["id"]).json()
    return admin, group, event


def _guest_post(client, event_id, body):
    # The participant cookie is `Secure`, only round-tripped over https.
    client.base_url = "https://testserver"
    client.cookies.clear()
    resp = client.post("/carpool/events/" + event_id + "/posts", json=body)
    assert resp.status_code == 201
    client.cookies.clear()
    return resp.json()


def test_member_create_persists_contact_email_and_claim_emails_it(client, sent):
    admin_headers = _register_and_login(client, "cpn1-admin@example.com")
    driver_headers = _register_and_login(client, "cpn1-driver@example.com")
    rider_headers = _register_and_login(client, "cpn1-rider@example.com")
    group = _make_group(client, admin_headers)
    _add_member(client, admin_headers, group["id"], "cpn1-driver@example.com")
    _add_member(client, admin_headers, group["id"], "cpn1-rider@example.com")
    event = _make_event(client, admin_headers, group["id"]).json()
    post = client.post(
        "/carpool/events/" + event["id"] + "/posts",
        json=_driver_post(contact_email="ride@example.com"),
        headers=driver_headers,
    ).json()
    assert post["contact_email"] == "ride@example.com"

    assert client.post("/carpool/posts/" + post["id"] + "/claims", json={}, headers=rider_headers).status_code == 201
    assert len(sent) == 1
    assert sent[0]["to"] == "ride@example.com"
    assert f"{_base()}/groups/{group['id']}?tab=carpool" in sent[0]["html"]


def test_guest_create_persists_contact_email_and_interest_emails_it(client, sent):
    _admin, group, event = _guest_group(client, "cpn2")
    post = _guest_post(
        client, event["id"], _rider_post(local_id="dev-g2", display_name="Gia", contact_email="gia@example.com")
    )
    assert post["contact_email"] == "gia@example.com"

    driver_headers = _register_and_login(client, "cpn2-driver@example.com")
    _add_member(client, _admin, group["id"], "cpn2-driver@example.com")
    assert (
        client.post("/carpool/posts/" + post["id"] + "/interests", json={}, headers=driver_headers).status_code
        == 201
    )
    assert len(sent) == 1
    assert sent[0]["to"] == "gia@example.com"
    # A guest owner can't open the member page: no nickname means the
    # join link's carpool tab.
    assert f"{_base()}/join/{group['join_code']}?tab=carpool" in sent[0]["html"]
    assert "/groups/" not in sent[0]["html"]


def test_member_owner_without_contact_email_falls_back_to_account_email(client, sent):
    admin_headers, _driver_headers, group, _event, driver_post = _setup_driver_post(client, "cpn3")
    rider_headers = _register_and_login(client, "cpn3-rider@example.com")
    _add_member(client, admin_headers, group["id"], "cpn3-rider@example.com")

    assert client.post("/carpool/posts/" + driver_post["id"] + "/claims", json={}, headers=rider_headers).status_code == 201
    assert [c["to"] for c in sent] == ["cpn3-driver@example.com"]


def test_guest_owner_without_contact_email_gets_nothing(client, sent):
    admin, group, event = _guest_group(client, "cpn4")
    post = _guest_post(client, event["id"], _rider_post(local_id="dev-g4", display_name="Hal"))

    assert client.post("/carpool/posts/" + post["id"] + "/interests", json={}, headers=admin).status_code == 201
    assert sent == []


def test_guest_owner_link_uses_clean_url_when_nickname_and_password(client, sent):
    admin, group, event = _guest_group(client, "cpn5", password="s3cret", nickname="cpnfive")
    post = _guest_post(
        client, event["id"], _rider_post(local_id="dev-g5", display_name="Ivy", contact_email="ivy@example.com")
    )

    assert client.post("/carpool/posts/" + post["id"] + "/interests", json={}, headers=admin).status_code == 201
    assert f'href="{_base()}/cpnfive/carpool"' in sent[0]["html"]


def test_guest_owner_link_uses_join_link_when_nickname_without_password(client, sent):
    admin, group, event = _guest_group(client, "cpn6", nickname="cpnsix")
    post = _guest_post(
        client, event["id"], _rider_post(local_id="dev-g6", display_name="Jo", contact_email="jo@example.com")
    )

    assert client.post("/carpool/posts/" + post["id"] + "/interests", json={}, headers=admin).status_code == 201
    assert f"{_base()}/join/{group['join_code']}?tab=carpool" in sent[0]["html"]
    assert "/cpnsix/" not in sent[0]["html"]


def test_user_text_in_the_email_is_html_escaped(client, sent):
    admin_headers = _register_and_login(client, "cpn7-admin@example.com")
    group = _make_group(client, admin_headers)
    _set_carpool_page_settings(client, admin_headers, group["id"], audience="everyone")
    event = _make_event(client, admin_headers, group["id"], title="<b>Gig</b>").json()
    post = client.post(
        "/carpool/events/" + event["id"] + "/posts",
        json=_driver_post(contact_email="owner@example.com"),
        headers=admin_headers,
    ).json()

    client.base_url = "https://testserver"
    client.cookies.clear()
    evil = '<a href="https://evil.example">x</a>'
    resp = client.post(
        "/carpool/posts/" + post["id"] + "/claims",
        json={"local_id": "dev-g7", "display_name": evil},
    )
    assert resp.status_code == 201
    body = sent[0]["html"]
    assert "<a href=\"https://evil.example\">" not in body
    assert "&lt;a href=&quot;https://evil.example&quot;&gt;x&lt;/a&gt;" in body
    assert "&lt;b&gt;Gig&lt;/b&gt;" in body
    assert "<b>Gig</b>" not in body


@pytest.mark.parametrize("post_status", ["hidden", "cancelled"])
def test_claim_on_closed_post_rejected_without_email(client, sent, post_status):
    admin_headers, _driver_headers, group, _event, driver_post = _setup_driver_post(client, "cpn8" + post_status)
    rider_email = "cpn8" + post_status + "-rider@example.com"
    rider_headers = _register_and_login(client, rider_email)
    _add_member(client, admin_headers, group["id"], rider_email)
    client.patch("/carpool/posts/" + driver_post["id"], json={"status": post_status}, headers=admin_headers)

    for headers in (rider_headers, admin_headers):
        rejected = client.post("/carpool/posts/" + driver_post["id"] + "/claims", json={}, headers=headers)
        assert rejected.status_code == 409
        assert rejected.json()["detail"] == "This post is no longer open"
    assert sent == []


def test_interest_on_closed_post_rejected_without_email(client, sent):
    admin_headers = _register_and_login(client, "cpn9-admin@example.com")
    member_headers = _register_and_login(client, "cpn9-member@example.com")
    group = _make_group(client, admin_headers)
    _add_member(client, admin_headers, group["id"], "cpn9-member@example.com")
    event = _make_event(client, admin_headers, group["id"]).json()
    rider_post = client.post(
        "/carpool/events/" + event["id"] + "/posts", json=_rider_post(), headers=member_headers
    ).json()
    client.patch("/carpool/posts/" + rider_post["id"], json={"status": "hidden"}, headers=admin_headers)

    rejected = client.post("/carpool/posts/" + rider_post["id"] + "/interests", json={}, headers=admin_headers)
    assert rejected.status_code == 409
    assert sent == []


def test_claimant_backing_out_emails_the_owner(client, sent):
    admin_headers, _driver_headers, group, event, driver_post = _setup_driver_post(client, "cpn10")
    rider_headers = _register_and_login(client, "cpn10-rider@example.com", name="<i>Rae</i>")
    _add_member(client, admin_headers, group["id"], "cpn10-rider@example.com")
    claim = client.post("/carpool/posts/" + driver_post["id"] + "/claims", json={}, headers=rider_headers).json()
    sent.clear()

    assert client.delete("/carpool/claims/" + claim["id"], headers=rider_headers).status_code == 204
    assert len(sent) == 1
    assert sent[0]["to"] == "cpn10-driver@example.com"
    assert "backed out" in sent[0]["html"]
    assert "&lt;i&gt;Rae&lt;/i&gt;" in sent[0]["html"]
    assert f"{_base()}/groups/{group['id']}?tab=carpool" in sent[0]["html"]


def test_owner_removing_a_claim_sends_nothing(client, sent):
    admin_headers, driver_headers, group, _event, driver_post = _setup_driver_post(client, "cpn11")
    rider_headers = _register_and_login(client, "cpn11-rider@example.com")
    _add_member(client, admin_headers, group["id"], "cpn11-rider@example.com")
    claim = client.post("/carpool/posts/" + driver_post["id"] + "/claims", json={}, headers=rider_headers).json()
    sent.clear()

    assert client.delete("/carpool/claims/" + claim["id"], headers=driver_headers).status_code == 204
    assert sent == []


def test_admin_removing_a_claim_emails_the_owner(client, sent):
    admin_headers, _driver_headers, group, _event, driver_post = _setup_driver_post(client, "cpn12")
    rider_headers = _register_and_login(client, "cpn12-rider@example.com")
    _add_member(client, admin_headers, group["id"], "cpn12-rider@example.com")
    claim = client.post("/carpool/posts/" + driver_post["id"] + "/claims", json={}, headers=rider_headers).json()
    sent.clear()

    assert client.delete("/carpool/claims/" + claim["id"], headers=admin_headers).status_code == 204
    assert [c["to"] for c in sent] == ["cpn12-driver@example.com"]
    assert "admin removed" in sent[0]["html"]


def test_withdrawing_interest_emails_guest_owner_with_guest_link(client, sent):
    admin, group, event = _guest_group(client, "cpn13")
    post = _guest_post(
        client, event["id"], _rider_post(local_id="dev-g13", display_name="Kit", contact_email="kit@example.com")
    )
    interest = client.post("/carpool/posts/" + post["id"] + "/interests", json={}, headers=admin).json()
    sent.clear()

    assert client.delete("/carpool/interests/" + interest["id"], headers=admin).status_code == 204
    assert len(sent) == 1
    assert sent[0]["to"] == "kit@example.com"
    assert "backed out" in sent[0]["html"]
    assert f"{_base()}/join/{group['join_code']}?tab=carpool" in sent[0]["html"]


def test_guest_owner_removing_an_interest_sends_nothing(client, sent):
    admin, group, event = _guest_group(client, "cpn14")
    client.base_url = "https://testserver"
    client.cookies.clear()
    post = client.post(
        "/carpool/events/" + event["id"] + "/posts",
        json=_rider_post(local_id="dev-g14", display_name="Lu", contact_email="lu@example.com"),
    ).json()
    owner_cookies = dict(client.cookies)
    client.cookies.clear()
    interest = client.post("/carpool/posts/" + post["id"] + "/interests", json={}, headers=admin).json()
    sent.clear()

    client.cookies.update(owner_cookies)
    assert client.delete("/carpool/interests/" + interest["id"] + "?local_id=dev-g14").status_code == 204
    assert sent == []
