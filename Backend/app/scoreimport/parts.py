"""Part edits: part lists, written voices, divisi desks, condensed staves.

A condensed choral staff prints two or more singers on one staff, either
as chords or as separate stemmed voices. These functions turn one such
measure into one measure per singer ("desk"), ordered top to bottom.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from xml.etree import ElementTree as ET

from app.scoreimport.musicxml import chord_groups, midi, note_events

_TIMED = {"note", "backup", "forward"}


@dataclass(frozen=True)
class PartEntry:
    """One `<score-part>` row: id, printed name and abbreviation."""

    id: str
    name: str
    abbreviation: str | None = None


def set_part_list(root: ET.Element, entries: list[PartEntry], parts: dict[str, ET.Element]) -> None:
    """Replace the score's parts with `parts`, ordered and named by `entries`."""
    part_list = root.find("part-list")
    if part_list is None:
        raise ValueError("Score has no part-list")
    if {entry.id for entry in entries} != set(parts):
        raise ValueError("Part list entries and parts differ")
    for old in part_list.findall("score-part"):
        part_list.remove(old)
    for old in root.findall("part"):
        root.remove(old)
    for entry in entries:
        row = ET.SubElement(part_list, "score-part", id=entry.id)
        ET.SubElement(row, "part-name").text = entry.name
        if entry.abbreviation:
            ET.SubElement(row, "part-abbreviation").text = entry.abbreviation
        part = parts[entry.id]
        part.set("id", entry.id)
        root.append(part)


def voices_in(measure: ET.Element) -> list[str]:
    """Written voice numbers with notes in a measure, in first-seen order."""
    seen: list[str] = []
    for note in measure.findall("note"):
        voice = note.findtext("voice") or "1"
        if voice not in seen:
            seen.append(voice)
    return seen


def _shell(source: ET.Element) -> ET.Element:
    """A copy of a measure without its timed content; barlines stay last."""
    result = ET.Element("measure", source.attrib)
    for child in source:
        if child.tag not in _TIMED and child.tag != "barline":
            result.append(deepcopy(child))
    return result


def _close(result: ET.Element, source: ET.Element) -> ET.Element:
    for child in source:
        if child.tag == "barline":
            result.append(deepcopy(child))
    return result


def extract_voice(source: ET.Element, voice: str) -> ET.Element:
    """One written voice of a shared staff as a single-voice measure.

    Notes keep their onsets: a gap before one of the voice's notes becomes
    a `<forward>`. Non-note content (attributes, directions) is kept.
    """
    result = _shell(source)
    cursor = 0
    found = False
    for onset, note in note_events(source):
        if (note.findtext("voice") or "1") != voice:
            continue
        found = True
        chord = note.find("chord") is not None
        if not chord:
            if onset < cursor:
                raise ValueError(f"Voice {voice} overlaps itself in measure {source.get('number')}")
            if onset > cursor:
                ET.SubElement(ET.SubElement(result, "forward"), "duration").text = str(onset - cursor)
        copy = deepcopy(note)
        voice_element = copy.find("voice")
        if voice_element is not None:
            voice_element.text = "1"
        result.append(copy)
        if not chord:
            cursor = onset + int(note.findtext("duration") or 0)
    if not found:
        raise ValueError(f"Measure {source.get('number')} has no voice {voice}")
    return _close(result, source)


def desk_pitch_index(desk: int, desks: int, chord_size: int) -> int:
    """Which chord note, counted from the top, a desk sings.

    Desks are numbered from the top. With fewer pitches than desks the
    desks are shared out as evenly as possible and the lower pitches take
    any extra desk: three pitches over four desks give the top two desks
    their own note and the bottom two share the lowest. With more
    pitches than desks the outer desks take the outer notes.
    """
    if not 0 <= desk < desks:
        raise ValueError(f"Desk {desk} outside 0..{desks - 1}")
    if chord_size < 1:
        raise ValueError("Empty chord")
    if chord_size > desks:
        return 0 if desks == 1 else round(desk * (chord_size - 1) / (desks - 1))
    base, extra = divmod(desks, chord_size)
    sizes = [base] * (chord_size - extra) + [base + 1] * extra
    total = 0
    for index, size in enumerate(sizes):
        total += size
        if desk < total:
            return index
    raise AssertionError("unreachable")


def split_chords(source: ET.Element, desk: int, desks: int) -> ET.Element:
    """One desk's line from a single-voice chordal measure.

    Every chord keeps the desk's note (see `desk_pitch_index`); lone notes
    and rests are shared by every desk. Stem and beam are carried over from
    the chord's first note when the chosen note lacks them, and a lyric
    printed on any note of the chord goes to the chosen one.
    """
    if source.find("backup") is not None:
        raise ValueError(f"Measure {source.get('number')} has several voices; extract them first")
    measure = deepcopy(source)
    for group in chord_groups(measure):
        if len(group) == 1:
            chosen = group[0]
        else:
            if any(note.find("pitch") is None for note in group):
                raise ValueError(f"Mixed rest and chord in measure {source.get('number')}")
            ranked = sorted(group, key=midi, reverse=True)
            chosen = ranked[desk_pitch_index(desk, desks, len(ranked))]
            first = group[0]
            for tag in ("stem", "beam"):
                if chosen.find(tag) is None:
                    for item in first.findall(tag):
                        chosen.append(deepcopy(item))
            if not chosen.findall("lyric"):
                donor = next((n for n in group if n.findall("lyric")), None)
                if donor is not None:
                    for lyric in donor.findall("lyric"):
                        chosen.append(deepcopy(lyric))
            chord = chosen.find("chord")
            if chord is not None:
                chosen.remove(chord)
        for note in group:
            if note is not chosen:
                measure.remove(note)
        voice = chosen.find("voice")
        if voice is not None:
            voice.text = "1"
    return measure


def split_measure(source: ET.Element, desks: int) -> list[ET.Element]:
    """Split a condensed measure into one measure per desk, top to bottom.

    A measure with as many written voices as desks gives each desk one
    voice (the first-written voice on top, as engravers write them).
    Otherwise it must be a single chordal voice, split by pitch.
    """
    voices = voices_in(source)
    if len(voices) == desks and desks > 1:
        return [extract_voice(source, voice) for voice in voices]
    if len(voices) > 1:
        raise ValueError(f"Measure {source.get('number')} has {len(voices)} voices for {desks} desks")
    return [split_chords(source, desk, desks) for desk in range(desks)]


def expand_condensed_part(part: ET.Element, desks: int, part_ids: list[str]) -> list[ET.Element]:
    """Split a condensed staff (SA, TB, SSA) into one `<part>` per desk."""
    if len(part_ids) != desks:
        raise ValueError("Need one part id per desk")
    results = [ET.Element("part", id=part_id) for part_id in part_ids]
    for measure in part.findall("measure"):
        for result, line in zip(results, split_measure(measure, desks)):
            result.append(line)
    return results
