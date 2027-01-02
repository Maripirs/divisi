"""Whose counter a request lands on (`app/core/rate_limit.py`)."""

import pytest

from app.core import rate_limit
from app.core.config import get_settings

SECRET = "shared-secret"


@pytest.fixture
def shared_secret(monkeypatch):
    monkeypatch.setattr(get_settings(), "client_ip_secret", SECRET)


def _via_frontend(ip, secret=SECRET):
    return {rate_limit.CLIENT_IP_HEADER: ip, rate_limit.CLIENT_IP_SECRET_HEADER: secret}


def _login(client, headers):
    return client.post("/auth/login", json={"email": "x@example.com", "password": "wrong"}, headers=headers)


def _use_up_logins(client, headers):
    for _ in range(rate_limit._AUTH_MAX_REQUESTS_PER_WINDOW):
        assert _login(client, headers).status_code == 401
    assert _login(client, headers).status_code == 429


def test_visitors_behind_the_frontend_have_separate_limits(client, shared_secret):
    _use_up_logins(client, _via_frontend("203.0.113.1"))
    assert _login(client, _via_frontend("203.0.113.2")).status_code == 401


@pytest.mark.parametrize("secret", ["", "wrong", "caf\u00e9".encode()])
def test_a_claimed_address_without_the_secret_is_ignored(client, shared_secret, secret):
    _use_up_logins(client, _via_frontend("203.0.113.1", secret))
    assert _login(client, _via_frontend("203.0.113.2", secret)).status_code == 429


def test_an_empty_secret_setting_never_matches(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "client_ip_secret", "")
    _use_up_logins(client, _via_frontend("203.0.113.1", ""))
    assert _login(client, _via_frontend("203.0.113.2", "")).status_code == 429


def test_direct_callers_are_told_apart_by_cloudflares_header(client):
    _use_up_logins(client, {"cf-connecting-ip": "203.0.113.1"})
    assert _login(client, {"cf-connecting-ip": "203.0.113.2"}).status_code == 401


def test_x_forwarded_for_is_ignored(client):
    _use_up_logins(client, {"x-forwarded-for": "203.0.113.1"})
    assert _login(client, {"x-forwarded-for": "203.0.113.2"}).status_code == 429


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("203.0.113.1", "203.0.113.1"),
        ("::ffff:203.0.113.1", "203.0.113.1"),
        ("2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"),
        ("::1", "::/64"),
        ("not-an-ip", None),
        (None, None),
    ],
)
def test_normalize_ip(raw, expected):
    assert rate_limit._normalize_ip(raw) == expected


def test_guest_password_guesses_have_their_own_tighter_limit(client):
    headers = {"cf-connecting-ip": "203.0.113.1"}
    for _ in range(rate_limit._GUEST_PASSWORD_MAX_PER_WINDOW):
        assert client.post("/guest/NOSUCHCD/auth", json={"password": "x"}, headers=headers).status_code == 404
    assert client.post("/guest/NOSUCHCD/auth", json={"password": "x"}, headers=headers).status_code == 429
    assert client.get("/guest/NOSUCHCD", headers=headers).status_code == 404


def test_stale_counters_are_dropped(monkeypatch):
    monkeypatch.setattr(rate_limit, "_hits", {"auth:old": [0.0], "auth:new": [5000.0]})
    rate_limit._prune(5001.0)
    assert list(rate_limit._hits) == ["auth:new"]
