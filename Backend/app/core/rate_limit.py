"""Minimal per-IP rate limiting for B6's unauthenticated guest endpoints
(the brute-force hardening called for in `Backend/plan.md`'s B6), for
the `/auth/login` and `/auth/register` endpoints (online password
brute-forcing / email-enumeration hardening), and for the public group
request form (spam).

Fixed-window counter, in-process memory only. Deliberately not a real
distributed limiter (Redis, etc.): fine for a single-instance MVP behind
one uvicorn worker, and cheap to replace later if the API scales to
multiple processes/instances without touching call sites, see B6's log.
"""

import hmac
import ipaddress
import time
from collections import defaultdict

from fastapi import HTTPException, Request, status

from app.core.config import get_settings

_WINDOW_SECONDS = 60
# One guest page view costs several requests, and a whole choir on the
# rehearsal room's Wi-Fi shares one address, so this has to fit a room full
# of people opening the app at once. Join codes carry ~40 bits
# (`app/core/join_codes.py`), so guessing one stays impractical at this rate.
_MAX_REQUESTS_PER_WINDOW = 300

# Routes that check a group's guest password, which a person chose and is
# far easier to guess than a join code. Counted on top of the limit above.
_GUEST_PASSWORD_MAX_PER_WINDOW = 20

_AUTH_WINDOW_SECONDS = 60
_AUTH_MAX_REQUESTS_PER_WINDOW = 10

# M8: the public "request a group" form. Each hit writes a row the owner has
# to read, so this is far tighter than the others.
_GROUP_REQUEST_WINDOW_SECONDS = 600
_GROUP_REQUEST_MAX_PER_WINDOW = 5

# Shared across every bucket, keyed by `f"{bucket}:{ip}"` rather than just
# `ip`, so two limits never share a counter -- and so tests
# can reset every bucket at once by clearing this one dict (see
# `tests/conftest.py`'s `client` fixture).
_hits: dict[str, list[float]] = defaultdict(list)


# Past this many counters, ones with no recent hit are dropped.
_PRUNE_ABOVE = 5000
_LONGEST_WINDOW_SECONDS = _GROUP_REQUEST_WINDOW_SECONDS

# Sent by the Frontend's server on every call it makes here
# (`Frontend/src/lib/server/clientIp.ts`).
CLIENT_IP_HEADER = "x-divisi-client-ip"
CLIENT_IP_SECRET_HEADER = "x-divisi-client-ip-secret"


def _normalize_ip(raw: str | None) -> str | None:
    """`raw` as a counter key, or None if it isn't an IP address. IPv6 is
    cut to its /64, the block one household or phone usually gets: counting
    full addresses would let one device use a fresh one per request."""
    try:
        ip = ipaddress.ip_address((raw or "").strip())
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped:
            return str(ip.ipv4_mapped)
        return str(ipaddress.IPv6Network((int(ip), 64), strict=False))
    return str(ip)


def _client_key(request: Request) -> str:
    """The visitor's address, from the first source that can be trusted:

    1. The Frontend server's own header, only with the shared secret:
       anyone can call this API directly and claim any address.
    2. `CF-Connecting-IP`, for browsers calling this API directly. Render
       sits behind Cloudflare, which overwrites whatever a client sends.
       (`X-Forwarded-For` is no good: a client can prepend to it.)
    3. The socket address, which on Render is an internal proxy.
    """
    secret = get_settings().client_ip_secret
    sent = request.headers.get(CLIENT_IP_SECRET_HEADER, "")
    if secret and hmac.compare_digest(sent.encode(), secret.encode()):
        ip = _normalize_ip(request.headers.get(CLIENT_IP_HEADER))
        if ip:
            return ip
    ip = _normalize_ip(request.headers.get("cf-connecting-ip"))
    if ip:
        return ip
    return request.client.host if request.client else "unknown"


def _prune(now: float) -> None:
    for key in [k for k, hits in _hits.items() if not hits or hits[-1] <= now - _LONGEST_WINDOW_SECONDS]:
        _hits.pop(key, None)


def _check_rate_limit(bucket: str, request: Request, max_requests: int, window_seconds: int) -> None:
    now = time.monotonic()
    if len(_hits) > _PRUNE_ABOVE:
        _prune(now)
    key = f"{bucket}:{_client_key(request)}"
    window_start = now - window_seconds
    recent = [t for t in _hits[key] if t > window_start]
    if len(recent) >= max_requests:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many requests, try again shortly")
    recent.append(now)
    _hits[key] = recent


def rate_limit_guest(request: Request) -> None:
    _check_rate_limit("guest", request, _MAX_REQUESTS_PER_WINDOW, _WINDOW_SECONDS)


def rate_limit_guest_password(request: Request) -> None:
    _check_rate_limit("guest-password", request, _GUEST_PASSWORD_MAX_PER_WINDOW, _WINDOW_SECONDS)


def rate_limit_auth(request: Request) -> None:
    _check_rate_limit("auth", request, _AUTH_MAX_REQUESTS_PER_WINDOW, _AUTH_WINDOW_SECONDS)


def rate_limit_group_request(request: Request) -> None:
    _check_rate_limit(
        "group-request", request, _GROUP_REQUEST_MAX_PER_WINDOW, _GROUP_REQUEST_WINDOW_SECONDS
    )
