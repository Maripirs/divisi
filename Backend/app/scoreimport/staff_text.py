"""Drop staff text that OCR filed as lyrics.

Audiveris reads every text line under a staff as a lyric candidate, so
dynamics ("mp", "cresc."), tempo and expression marks ("rit.", "a
tempo", "p smoothly") and stray measure or rehearsal numbers end up as
syllables on nearby notes. `strip_staff_text` removes those lyrics and
leaves the music alone.

A lyric goes when its text is only:
- a dynamic (`p` to `ffff`, `mp`, `mf`, `sfz`, ...), including the
  common OCR misreads of `m` (`rn`, `lll`, `in`);
- a musical direction from `DIRECTIONS` or `PHRASES` (Italian terms and
  their abbreviations, plus a few French and German ones that are never
  sung words);
- a number.

Some direction words are also sung words in a shipped language (`piu`,
`poco`, `dolce`, `e`, `a`, `sehr`, `doux`, `lento`, `softly`): those in
`AMBIGUOUS` only go when they sit next to a direction in the same part
and lyric line, at the same height (`default-y`) as it and at most a
bar away, as in "p smoothly" or "poco rit.". A sung "a" on the lyric
line next to a dynamic OCR read lower down stays.
"""

from __future__ import annotations

import re
import unicodedata
from copy import deepcopy
from dataclasses import dataclass
from xml.etree import ElementTree as ET

# Italian, then the few non-Italian marks that are not sung words.
DIRECTIONS = frozenset("""
    cresc cres crescendo decresc decrescendo decr dim dimin diminuendo
    rit ritard ritardando riten ritenuto rall rallent rallentando accel
    accelerando allarg allargando string stringendo smorz smorzando
    morendo calando perdendosi sost sostenuto espr espress espressivo
    marc marcato stacc staccato legato tenuto pizz arco unis div divisi
    tutti rubato cantabile legg leggiero leggero grazioso maestoso
    animato agitato moderato andante andantino adagio larghetto
    allegretto vivace sforzando fortissimo pianissimo dolcissimo
    tranq
    cedez retenez serrez rallentir
    zuruckhaltend
""".split())

# Direction words that are also sung words somewhere.
AMBIGUOUS = frozenset("""
    piu meno poco molto sempre subito sub con senza e a ma non troppo
    assai dolce forte piano mosso moto voce sotto mezza mezzo simile sim
    tempo primo lento largo presto allegro tranquillo solo soli ten
    smoothly gently softly slowly lightly broadly freely warmly
    tenderly sweetly quietly firmly faster slower
    langsam ruhig zart sehr etwas lebhaft bewegt breit massig innig
    schnell leise stark nicht mit
    lent doux tres peu un anime retenu vif gai modere en dehors plus
    moins au mouvement
    suave despacio rapido mas muy
""".split())

# Several-word directions, matched across neighbouring lyrics. French ones
# ("un peu", "en dehors") are everyday sung words, so they only go next
# to a direction.
PHRASES = (
    ("a", "tempo"), ("tempo", "primo"), ("tempo", "i"), ("poco", "a", "poco"),
    ("sotto", "voce"), ("mezza", "voce"), ("mezzo", "voce"), ("colla", "voce"),
    ("con", "moto"), ("piu", "mosso"), ("meno", "mosso"),
)

_DYNAMICS = frozenset("""
    p pp ppp pppp f ff fff ffff mp mf sf sff sfz sffz sfp sfpp fp fz rf rfz
""".split())
_MISREAD_M = re.compile(r"^(?:rn|lll|ll|iii|in|nn)(?=[pf]$)")
_NUMBER = re.compile(r"^\d+$")
# Lyrics further apart than this (tenths) are on different text lines.
SAME_LINE_DY = 8.0


@dataclass(frozen=True)
class DroppedLyric:
    part_id: str
    measure: str
    text: str
    reason: str  # "dynamic", "direction", "number" or "next to direction"


@dataclass(frozen=True)
class StaffTextReport:
    dropped: tuple[DroppedLyric, ...]


def tokens(text: str) -> list[str]:
    """Lower-case words with accents, punctuation and ligatures folded away."""
    folded = unicodedata.normalize("NFKD", text)
    folded = "".join(ch for ch in folded if not unicodedata.combining(ch)).lower()
    return [word for word in (re.sub(r"[^\w]", "", raw) for raw in folded.split()) if word]


def word_kind(word: str) -> str | None:
    """'dynamic', 'direction', 'number', 'ambiguous' or None for a folded word."""
    if word in _DYNAMICS or _MISREAD_M.sub("m", word) in _DYNAMICS:
        return "dynamic"
    if _NUMBER.match(word):
        return "number"
    if word in AMBIGUOUS:
        return "ambiguous"
    if word in DIRECTIONS:
        return "direction"
    return None


@dataclass
class _Entry:
    note: ET.Element
    lyric: ET.Element
    measure: str
    text: str
    words: list[str]
    y: float | None
    kinds: list[str | None]
    order: int
    bar: int  # measure index in the part


def _lyric_text(lyric: ET.Element) -> str:
    return " ".join((text.text or "").strip() for text in lyric.findall("text")).strip()


def _y(lyric: ET.Element) -> float | None:
    try:
        return float(lyric.get("default-y", ""))
    except ValueError:
        return None


def _lines(part: ET.Element) -> list[list[_Entry]]:
    """The part's lyrics in reading order, one list per lyric number."""
    lines: dict[str, list[_Entry]] = {}
    entries: list[_Entry] = []
    for bar, measure in enumerate(part.findall("measure")):
        for note in measure.findall("note"):
            for lyric in note.findall("lyric"):
                text = _lyric_text(lyric)
                words = tokens(text)
                if not words:
                    continue
                entry = _Entry(note, lyric, measure.get("number", ""), text, words, _y(lyric),
                               [word_kind(word) for word in words], len(entries), bar)
                entries.append(entry)
                lines.setdefault(lyric.get("number", "1"), []).append(entry)
    return list(lines.values())


def _mark_phrases(line: list[_Entry]) -> None:
    flat = [(entry, index) for entry in line for index in range(len(entry.words))]
    for phrase in PHRASES:
        size = len(phrase)
        for start in range(len(flat) - size + 1):
            window = flat[start:start + size]
            if tuple(entry.words[index] for entry, index in window) == phrase:
                for entry, index in window:
                    entry.kinds[index] = "direction"


def _entry_reason(entry: _Entry) -> str | None:
    """Why the whole lyric is staff text on its own, or None."""
    kinds = entry.kinds
    if None in kinds or all(kind == "ambiguous" for kind in kinds):
        return None
    for reason in ("dynamic", "direction", "number"):
        if reason in kinds:
            return reason
    return None


def _same_line(a: _Entry, b: _Entry) -> bool:
    return (a.y is not None and b.y is not None and abs(a.y - b.y) <= SAME_LINE_DY
            and abs(a.bar - b.bar) <= 1)


def _drop_in_line(line: list[_Entry]) -> list[tuple[_Entry, str]]:
    _mark_phrases(line)
    reasons: list[str | None] = [_entry_reason(entry) for entry in line]
    # Each lyric's nearest neighbours on its own text line: OCR can
    # interleave two lines ("Her Jack, p he smoothly went").
    neighbours: list[list[int]] = []
    for index, entry in enumerate(line):
        before = next((j for j in range(index - 1, -1, -1) if _same_line(entry, line[j])), None)
        after = next((j for j in range(index + 1, len(line)) if _same_line(entry, line[j])), None)
        neighbours.append([j for j in (before, after) if j is not None])
    changed = True
    while changed:
        changed = False
        for index, entry in enumerate(line):
            if reasons[index] is not None or any(kind != "ambiguous" for kind in entry.kinds):
                continue
            if any(reasons[j] is not None for j in neighbours[index]):
                reasons[index] = "next to direction"
                changed = True
    return [(entry, reason) for entry, reason in zip(line, reasons) if reason is not None]


def strip_staff_text(root: ET.Element) -> tuple[ET.Element, StaffTextReport]:
    """Remove lyrics that are dynamics, directions or numbers; returns a new root."""
    root = deepcopy(root)
    dropped: list[DroppedLyric] = []
    for part in root.findall("part"):
        found = [hit for line in _lines(part) for hit in _drop_in_line(line)]
        for entry, reason in sorted(found, key=lambda hit: hit[0].order):
            entry.note.remove(entry.lyric)
            dropped.append(DroppedLyric(part.get("id", ""), entry.measure, entry.text, reason))
    return root, StaffTextReport(tuple(dropped))
