"""Clean URLs: a group's optional nickname (`divisi.maripi.net/sfcc`) and
the short names of its pieces and custom pages (`/sfcc/der-abend`), which
share one namespace.

The one home for every rule about which strings may appear in those two
URL positions: the nickname format, the reserved first-segment list, the
group tab segments (`/sfcc/carpool`), and the piece-slug generator. The
Frontend never re-implements validation; it only shows the detail string
the Backend rejects a nickname with.

Pure functions apart from the two `unique_*_slug` helpers, which read the
group's existing slugs. The Alembic backfill (`b8e4d2a6c1f3`) carries its
own frozen copy of `slugify` and the reserved slug list, so a later edit
here can never change what an already-run migration did; a test keeps the
two in step for as long as they are meant to agree.
"""

from __future__ import annotations

import re
import unicodedata

from sqlalchemy.orm import Session

from app.db.models import CustomPage, Group, OwnerType, Piece

NICKNAME_MIN_LENGTH = 2
NICKNAME_MAX_LENGTH = 40

# Lowercase letters/digits in runs joined by single hyphens: no leading,
# trailing, or doubled hyphen. Length is checked separately so the error
# message can say which rule failed.
_NICKNAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")

# First URL segments a nickname may never take. Every top-level route in
# `Frontend/src/routes` (a test reads that directory and fails if one is
# missing here), the top-level static directories/files in
# `Frontend/static`, SvelteKit's own `_app`, the `/es` locale prefix, and a
# buffer of names we may want for real routes later.
RESERVED_NICKNAMES: frozenset[str] = frozenset(
    {
        # Frontend/src/routes
        "admin",
        "api",
        "demo-preview",
        "forgot-password",
        "groups",
        "home",
        "join",
        "login",
        "logout",
        "perform",
        "piece",
        "reset-password",
        "settings",
        "welcome",
        # Frontend/static, SvelteKit internals, locale prefixes
        "_app",
        "favicon.ico",
        "robots.txt",
        "fixtures",
        "soundfonts",
        "vendor",
        "pdfjs",
        "es",
        "en",
        # Buffer
        "about",
        "account",
        "app",
        "assets",
        "auth",
        "blog",
        "contact",
        "dashboard",
        "demo",
        "divisi",
        "docs",
        "group",
        "guest",
        "help",
        "library",
        "new",
        "nicknames",
        "oauth",
        "pieces",
        "pricing",
        "privacy",
        "profile",
        "register",
        "signup",
        "static",
        "status",
        "support",
        "terms",
        "user",
        "users",
        "www",
    }
)

# `/<nickname>/<segment>` deep links into a group page tab. Readable,
# hyphenated forms of the Frontend's internal tab keys; the Frontend maps
# them in `$lib/cleanUrls.ts` (`GROUP_TAB_SEGMENTS`), and a Frontend test
# checks its list against this one's contents via the shared names below.
GROUP_TAB_SEGMENTS: tuple[str, ...] = (
    "homework",
    "tracks",
    "weekly-notes",
    "members",
    "responsibilities",
    "carpool",
    "teams",
    "about",
)

# Second segments a piece slug may never take: every tab segment (so a
# piece titled "Carpool" can't shadow `/sfcc/carpool`), plus a buffer of
# sub-paths we may add under `/<nickname>/` later.
RESERVED_PIECE_SLUGS: frozenset[str] = frozenset(
    {
        *GROUP_TAB_SEGMENTS,
        "admin",
        "auth",
        "info",
        "join",
        "login",
        "logout",
        "new",
        "piece",
        "pieces",
        "settings",
        "unlock",
    }
)

# A page is also opened by `?tab=<slug>`, next to the Frontend's own tab keys.
# `primary` (Homework) is the one key that isn't already a tab segment.
RESERVED_PAGE_SLUGS: frozenset[str] = RESERVED_PIECE_SLUGS | {"primary"}

PIECE_SLUG_MAX_LENGTH = 60
# What an all-punctuation or all-non-Latin title (nothing survives ASCII
# folding) slugs to, before collision numbering.
_EMPTY_SLUG_FALLBACK = "piece"


class NicknameError(ValueError):
    """A nickname failed validation. `str(exc)` is the user-facing reason."""


def normalize_nickname(raw: str | None) -> str | None:
    """Trim + lowercase. Blank means "no nickname" (`None`)."""
    if raw is None:
        return None
    value = raw.strip().lower()
    return value or None


def validate_nickname(raw: str | None) -> str | None:
    """The normalized nickname, `None` for a cleared one, or `NicknameError`
    naming the first rule it breaks."""
    value = normalize_nickname(raw)
    if value is None:
        return None
    if not (NICKNAME_MIN_LENGTH <= len(value) <= NICKNAME_MAX_LENGTH):
        raise NicknameError(
            f"Nicknames must be {NICKNAME_MIN_LENGTH} to {NICKNAME_MAX_LENGTH} characters long"
        )
    if not _NICKNAME_RE.match(value):
        raise NicknameError(
            "Use only lowercase letters, numbers and single hyphens, not at the start or end"
        )
    if value in RESERVED_NICKNAMES:
        raise NicknameError("That nickname is reserved, please pick another one")
    return value


# Latin letters NFKD can't split into base + accent, which would otherwise
# just vanish ("Großer" -> "groer").
_TRANSLITERATIONS = str.maketrans(
    {"ß": "ss", "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE", "ø": "o", "Ø": "O", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ð": "d", "Ð": "D", "þ": "th", "Þ": "TH"}
)


def slugify(title: str, fallback: str = _EMPTY_SLUG_FALLBACK) -> str:
    """A title as a URL segment: accents folded to plain ASCII
    ("Fauré" -> "faure", "Großer" -> "grosser"), apostrophes dropped
    ("Didn't" -> "didnt"), lowercase, every run of anything else turned
    into one hyphen, trimmed to `PIECE_SLUG_MAX_LENGTH` without a dangling
    hyphen. Never empty."""
    folded = unicodedata.normalize("NFKD", re.sub(r"['\u2019]", "", title).translate(_TRANSLITERATIONS))
    ascii_only = folded.encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_only).strip("-")
    slug = slug[:PIECE_SLUG_MAX_LENGTH].rstrip("-")
    return slug or fallback


def pick_unique_slug(base: str, taken: set[str], reserved: frozenset[str] = RESERVED_PIECE_SLUGS) -> str:
    """`base`, or `base-2`, `base-3`, ... : the first that is neither taken
    nor reserved. A reserved `base` itself starts at `-2` too, so a piece
    titled "Homework" becomes `homework-2`."""
    if base not in taken and base not in reserved:
        return base
    n = 2
    while True:
        candidate = f"{base}-{n}"
        if candidate not in taken and candidate not in reserved:
            return candidate
        n += 1


def _taken_slugs(group_id: str, db: Session) -> set[str]:
    """Every slug in use by the group's pieces and custom pages. No database
    constraint spans the two tables, so this locks the group row until the
    caller commits: the next one to pick a slug waits and sees this one's."""
    db.query(Group.id).filter(Group.id == group_id).with_for_update(key_share=True).first()
    pieces = db.query(Piece.slug).filter(
        Piece.owner_type == OwnerType.group, Piece.owner_id == group_id, Piece.slug.isnot(None)
    )
    pages = db.query(CustomPage.slug).filter(CustomPage.group_id == group_id)
    return {row[0] for row in (*pieces, *pages)}


def unique_piece_slug(group_id: str, title: str, db: Session) -> str:
    """The slug a new piece titled `title` gets inside group `group_id`.
    Called once, at creation: a rename never touches it, so a shared link
    keeps working after the title changes."""
    return pick_unique_slug(slugify(title), _taken_slugs(group_id, db))


def unique_page_slug(group_id: str, title: str, db: Session) -> str:
    """Same as `unique_piece_slug`, for a custom page."""
    return pick_unique_slug(slugify(title, "page"), _taken_slugs(group_id, db), RESERVED_PAGE_SLUGS)
