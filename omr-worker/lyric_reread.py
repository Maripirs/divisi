"""Second read of Audiveris's lyric lines with Tesseract's LSTM engine.

Audiveris always runs Tesseract's legacy engine for text. On lyrics it
misreads letters the LSTM engine gets right ("lack" for "Jack", "eav" for
"leav", "000" for the vocalise "Ooo"; a "000" is filed as a number and never
reaches a note). The worker stops Audiveris after its TEXTS step, re-reads
each lyric line's region of the page with the LSTM engine, corrects the
lyric items' text in the book here, and lets Audiveris finish. Audiveris
then links the corrected syllables to notes and works out hyphenation and
melismas itself, so only the text changes.

This module is the pure part: reading lyric lines out of a sheet's XML,
parsing Tesseract's TSV, lining LSTM words up with Audiveris's items, and
writing the corrected text back. Running Tesseract and cropping the page
image live in `app.py`.
"""

from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass
from difflib import SequenceMatcher
from xml.etree import ElementTree as ET

# Item kinds that carry a lyric's text. "Number" is a word the legacy
# engine read as digits ("000" for "Ooo"); Audiveris never puts one on a
# note, so it only becomes a syllable when the LSTM reading has letters.
TEXT_KINDS = ("Syllable", "Number")
# Tesseract word confidence (0-100) an LSTM reading needs to replace text
# the legacy engine read as digits or symbols ("000", "V1", "]u")...
MIN_CONFIDENCE = 60.0
# ...and to replace a reading that is already letters. Then the LSTM text
# must also be at least as long and look alike: on the same lines LSTM
# drops letters ("sur" to "su", "cry" to "cy") about as often as it fixes
# one, while legacy misreads mostly keep the length ("lack" for "Jack").
# A legacy reading with no vowel ("GX" for "ex") counts as a misread.
LETTERS_MIN_CONFIDENCE = 80.0
MIN_SIMILARITY = 0.55
_VOWELS = set("aeiouyàáâäæèéêëìíîïòóôöùúûüœ")
# Hyphens, dashes and melisma underscores between syllables of one word.
_SYLLABLE_BREAK = re.compile(r"[-\u2010-\u2015_~]+")
# A syllable's core: letters, maybe an inner apostrophe ("o'er"), no digits.
_LETTERS = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*")
_EDGE_PUNCT = "\"'‘’“”.,;:!?()[] "


@dataclass(frozen=True)
class Item:
    """One lyric item of an Audiveris lyric line, x span in page pixels."""

    id: str
    kind: str
    value: str
    x: int
    w: int


@dataclass(frozen=True)
class Line:
    """One Audiveris lyric line: its bounds and items, left to right."""

    id: str
    x: int
    y: int
    w: int
    h: int
    items: tuple[Item, ...]


@dataclass(frozen=True)
class Word:
    """One word Tesseract read, x span in the same pixels as the items."""

    text: str
    conf: float
    x: int
    w: int


@dataclass(frozen=True)
class Edit:
    item_id: str
    old: str
    new: str


def _bounds(el: ET.Element) -> tuple[int, int, int, int] | None:
    b = el.find("bounds")
    if b is None:
        return None
    try:
        return tuple(int(b.get(k, "")) for k in ("x", "y", "w", "h"))  # type: ignore[return-value]
    except ValueError:
        return None


def lyric_lines(sheet_xml: bytes | str) -> list[Line]:
    """The lyric lines of one Audiveris sheet XML (`sheet#N/sheet#N.xml` in
    a `.omr` book), each with its items sorted left to right."""
    root = ET.fromstring(sheet_xml)
    items: dict[str, Item] = {}
    for el in root.iter("lyric-item"):
        b = _bounds(el)
        if b is None or not el.get("id"):
            continue
        items[el.get("id", "")] = Item(
            id=el.get("id", ""), kind=el.get("kind", ""), value=el.get("value", ""), x=b[0], w=b[2]
        )
    members: dict[str, list[Item]] = {}
    for rel in root.iter("relation"):
        if rel.find("containment") is not None and rel.get("target") in items:
            members.setdefault(rel.get("source", ""), []).append(items[rel.get("target", "")])
    lines = []
    for el in root.iter("lyric-line"):
        b = _bounds(el)
        if b is None:
            continue
        line_items = sorted(members.get(el.get("id", ""), []), key=lambda i: i.x)
        lines.append(Line(el.get("id", ""), *b, items=tuple(line_items)))
    return lines


def parse_tsv(tsv: str) -> dict[int, list[Word]]:
    """Words from Tesseract's TSV output, by page_num (1-based: one page per
    image of a list-file run). x is relative to that image."""
    pages: dict[int, list[Word]] = {}
    for row in csv.DictReader(io.StringIO(tsv), delimiter="\t", quoting=csv.QUOTE_NONE):
        text = (row.get("text") or "").strip()
        if row.get("level") != "5" or not text:
            continue
        try:
            page, conf = int(row["page_num"]), float(row["conf"])
            x, w = int(row["left"]), int(row["width"])
        except (KeyError, TypeError, ValueError):
            continue
        pages.setdefault(page, []).append(Word(text, conf, x, w))
    return pages


def syllables(text: str) -> list[str]:
    """The syllables of one LSTM word: split at hyphens, dashes and melisma
    underscores, keeping only pieces with letters ("leav-ing" -> leav, ing)."""
    return [p for p in _SYLLABLE_BREAK.split(text) if any(ch.isalpha() for ch in p)]


def _is_letters(core: str) -> bool:
    return bool(core) and _LETTERS.fullmatch(core) is not None


def better_reading(old: str, new: str, conf: float, min_conf: float = MIN_CONFIDENCE) -> bool:
    """Whether LSTM text `new` (word confidence `conf`) should replace
    Audiveris's `old`. Edge punctuation is ignored when comparing, and a
    change of case alone is never taken ("o" or "O" is a guess either
    way)."""
    old_core, new_core = old.strip(_EDGE_PUNCT), new.strip(_EDGE_PUNCT)
    if not _is_letters(new_core) or new_core.casefold() == old_core.casefold():
        return False
    a, b = old_core.casefold(), new_core.casefold()
    if not _is_letters(old_core) or (not _VOWELS & set(a) and _VOWELS & set(b)):
        # Digits, symbols, or no vowel at all ("GX" for "ex", "tmtb").
        return conf >= min_conf
    return (
        conf >= max(min_conf, LETTERS_MIN_CONFIDENCE)
        and len(b) >= len(a)
        and SequenceMatcher(None, a, b).ratio() >= MIN_SIMILARITY
    )


def _overlaps(a_x: int, a_w: int, b_x: int, b_w: int) -> bool:
    inter = min(a_x + a_w, b_x + b_w) - max(a_x, b_x)
    return inter > 0 and inter >= 0.5 * min(a_w, b_w)


def align_line(line: Line, words: list[Word], min_conf: float = MIN_CONFIDENCE) -> list[Edit]:
    """Text corrections for one lyric line from its LSTM words.

    Words and text items that overlap horizontally form groups. A group is
    only corrected when its words split into exactly as many syllables as
    it has text items (or as it has Syllable items, leaving stray numbers
    alone), and then pairwise in reading order, each pair only where
    `better_reading` takes the LSTM text. Anything else keeps Audiveris's
    reading."""
    texts = [i for i in line.items if i.kind in TEXT_KINDS]
    sylls = [(w, syllables(w.text)) for w in sorted(words, key=lambda w: w.x)]
    sylls = [(w, s) for w, s in sylls if s]
    if not texts or not sylls:
        return []

    # Union-find over items (0..n-1) and words (n..n+m-1).
    n = len(texts)
    parent = list(range(n + len(sylls)))

    def find(k: int) -> int:
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    for i, item in enumerate(texts):
        for j, (word, _) in enumerate(sylls):
            if _overlaps(item.x, item.w, word.x, word.w):
                parent[find(i)] = find(n + j)

    groups: dict[int, tuple[list[Item], list[tuple[Word, str]]]] = {}
    for i, item in enumerate(texts):
        groups.setdefault(find(i), ([], []))[0].append(item)
    for j, (word, pieces) in enumerate(sylls):
        groups.setdefault(find(n + j), ([], []))[1].extend((word, p) for p in pieces)

    edits: list[Edit] = []
    for group_items, pieces in groups.values():
        if not group_items or not pieces:
            continue
        targets = group_items
        if len(pieces) != len(targets):
            targets = [i for i in group_items if i.kind == "Syllable"]
        if len(pieces) != len(targets):
            continue
        for item, (word, piece) in zip(targets, pieces):
            if better_reading(item.value, piece, word.conf, min_conf):
                edits.append(Edit(item.id, item.value, piece))
    return edits


def _escape_attr(value: str) -> str:
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def apply_edits(sheet_xml: str, edits: list[Edit]) -> str:
    """Rewrite the edited lyric items' text in a sheet XML, and make each one
    a Syllable (a corrected "Number" then reaches its note). Only those
    attributes change; the rest of the file stays byte for byte."""
    by_id = {e.item_id: e for e in edits}
    if not by_id:
        return sheet_xml

    def fix(match: re.Match[str]) -> str:
        tag = match.group(0)
        item_id = re.search(r'\bid="([^"]*)"', tag)
        edit = by_id.get(item_id.group(1)) if item_id else None
        if edit is None:
            return tag
        tag = re.sub(r'\bkind="[^"]*"', 'kind="Syllable"', tag, count=1)
        return re.sub(r'\bvalue="[^"]*"', lambda _: f'value="{_escape_attr(edit.new)}"', tag, count=1)

    return re.sub(r"<lyric-item\b[^>]*>", fix, sheet_xml)


def crop_box(line: Line, width: int, height: int) -> tuple[int, int, int, int]:
    """The page region to re-read for a lyric line: its bounds plus a third
    of its height above and below and one height either side, inside the
    page."""
    pad_x, pad_y = line.h, max(4, line.h // 3)
    return (
        max(0, line.x - pad_x),
        max(0, line.y - pad_y),
        min(width, line.x + line.w + pad_x),
        min(height, line.y + line.h + pad_y),
    )
