"""ElementTree helpers for partwise MusicXML.

Times are in the measure's divisions, counted from the start of the
measure, following `<backup>`, `<forward>` and `<chord/>` the way a
MusicXML reader does.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from copy import deepcopy
from xml.etree import ElementTree as ET

_STEPS = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_DOCTYPE = re.compile(rb"<!DOCTYPE[^>]+>")
_ATTRIBUTE_ORDER = ("divisions", "key", "time", "staves", "part-symbol", "instruments",
                    "clef", "staff-details", "transpose", "directive", "measure-style")
PARTWISE_DOCTYPE = (
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" '
    '"http://www.musicxml.org/dtds/partwise.dtd">'
)


def midi(note: ET.Element) -> int:
    """MIDI number of a pitched `<note>`."""
    pitch = note.find("pitch")
    if pitch is None:
        raise ValueError("Expected a pitched note")
    step = pitch.findtext("step")
    alter = int(float(pitch.findtext("alter") or 0))
    octave = int(pitch.findtext("octave"))
    return 12 * (octave + 1) + _STEPS[step] + alter


def is_tie_continuation(note: ET.Element) -> bool:
    return any(tie.get("type") == "stop" for tie in note.findall("tie"))


def note_events(measure: ET.Element) -> list[tuple[int, ET.Element]]:
    """Every `<note>` in document order with its onset in divisions."""
    cursor = last = 0
    events = []
    for item in measure:
        if item.tag == "backup":
            cursor -= int(item.findtext("duration"))
        elif item.tag == "forward":
            cursor += int(item.findtext("duration"))
        elif item.tag == "note":
            chord = item.find("chord") is not None
            onset = last if chord else cursor
            last = onset
            events.append((onset, item))
            if not chord:
                cursor += int(item.findtext("duration") or 0)
    return events


def attack_notes(
    measure: ET.Element, *, skip_tie_continuations: bool = False
) -> list[tuple[int, ET.Element]]:
    """One pitched note per onset, the highest sounding one, in time order.

    With `skip_tie_continuations`, a note that only continues a tie does
    not count as an attack, so it never takes a syllable.
    """
    at: dict[int, list[ET.Element]] = defaultdict(list)
    for onset, note in note_events(measure):
        if note.find("pitch") is None:
            continue
        if skip_tie_continuations and is_tie_continuation(note):
            continue
        at[onset].append(note)
    return [(onset, max(notes, key=midi)) for onset, notes in sorted(at.items())]


def chord_groups(measure: ET.Element) -> list[list[ET.Element]]:
    """The measure's notes grouped into chords (a lone note is a group of one)."""
    groups: list[list[ET.Element]] = []
    for note in measure.findall("note"):
        if note.find("chord") is not None:
            if not groups:
                raise ValueError(f"Chord begins without a note in measure {measure.get('number')}")
            groups[-1].append(note)
        else:
            groups.append([note])
    return groups


def find_measure(part: ET.Element, number: int | str) -> ET.Element:
    matches = [m for m in part.findall("measure") if m.get("number") == str(number)]
    if len(matches) != 1:
        raise ValueError(f"Expected one measure {number} in part {part.get('id')}, found {len(matches)}")
    return matches[0]


def keyed_measures(part: ET.Element) -> dict[str, ET.Element]:
    """Measures by key: the number, plus "#2", "#3" for repeated numbers.

    Audiveris repeats a number when it splits a measure across a page
    turn, so the number alone is not unique.
    """
    seen: Counter = Counter()
    result = {}
    for measure in part.findall("measure"):
        number = measure.get("number", "")
        seen[number] += 1
        result[number if seen[number] == 1 else f"{number}#{seen[number]}"] = measure
    return result


def is_new_system(measure: ET.Element) -> bool:
    printed = measure.find("print")
    return printed is not None and (printed.get("new-system") == "yes" or printed.get("new-page") == "yes")


def put_attribute(measure: ET.Element, element: ET.Element) -> None:
    """Add a copy of an `<attributes>` child in schema order, unless one is there."""
    attributes = measure.find("attributes")
    if attributes is None:
        attributes = ET.Element("attributes")
        index = 1 if len(measure) and measure[0].tag == "print" else 0
        measure.insert(index, attributes)
    existing = attributes.find(element.tag)
    if existing is not None:
        return
    rank = _ATTRIBUTE_ORDER.index(element.tag) if element.tag in _ATTRIBUTE_ORDER else len(_ATTRIBUTE_ORDER)
    position = len(attributes)
    for i, child in enumerate(attributes):
        other = _ATTRIBUTE_ORDER.index(child.tag) if child.tag in _ATTRIBUTE_ORDER else len(_ATTRIBUTE_ORDER)
        if other > rank:
            position = i
            break
    attributes.insert(position, deepcopy(element))


def parts_by_id(root: ET.Element) -> dict[str, ET.Element]:
    return {part.get("id"): part for part in root.findall("part")}


def divisions(part: ET.Element) -> int:
    value = part.findtext("measure/attributes/divisions")
    if value is None:
        raise ValueError(f"Part {part.get('id')} declares no divisions")
    return int(value)


def set_lyric(note: ET.Element, text: str | None, syllabic: str = "single", *, number: str = "1") -> None:
    """Replace a note's lyrics with one syllable, or remove them for None."""
    for old in note.findall("lyric"):
        note.remove(old)
    if text is not None:
        add_lyric(note, text, syllabic, number=number)


def add_lyric(note: ET.Element, text: str, syllabic: str = "single", *, number: str = "1") -> ET.Element:
    lyric = ET.SubElement(note, "lyric", {"number": number, "name": number})
    ET.SubElement(lyric, "syllabic").text = syllabic
    ET.SubElement(lyric, "text").text = text
    return lyric


def remove_ties(note: ET.Element) -> None:
    for tie in note.findall("tie"):
        note.remove(tie)
    notations = note.find("notations")
    if notations is not None:
        for tied in notations.findall("tied"):
            notations.remove(tied)
        if len(notations) == 0:
            note.remove(notations)


def music_fingerprint(element: ET.Element) -> bytes:
    """Canonical bytes of an element with every `<lyric>` removed.

    Two fingerprints match when lyric edits are the only difference.
    """
    clone = deepcopy(element)
    for parent in clone.iter():
        for child in list(parent):
            if child.tag == "lyric":
                parent.remove(child)
    return ET.canonicalize(ET.tostring(clone, encoding="unicode"), strip_text=True).encode()


def sung_lyric_count(root: ET.Element) -> int:
    return sum(bool((lyric.findtext("text") or "").strip()) for lyric in root.iter("lyric"))


def doctype_of(data: bytes) -> str | None:
    match = _DOCTYPE.search(data.split(b"<score-partwise", 1)[0])
    return match.group().decode() if match else None


def serialize(root: ET.Element, *, doctype: str | None = PARTWISE_DOCTYPE, indent: bool = True) -> bytes:
    """UTF-8 MusicXML bytes with an XML declaration and optional doctype."""
    if indent:
        ET.indent(root, space="  ")
    head = b'<?xml version="1.0" encoding="utf-8"?>\n'
    if doctype:
        head += doctype.encode() + b"\n"
    return head + ET.tostring(root, encoding="utf-8") + b"\n"
