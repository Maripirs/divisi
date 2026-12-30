"""Write reviewed lyrics onto raw MusicXML notes without touching the music.

A lyric lane is one part's typed lyric line for a measure range, usually
one printed system. Its syllables go onto the part's note attacks in
order; a count mismatch fails the lane instead of shifting every later
syllable. See `app.lyrics.text.parse_syllables` for the typed format.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from xml.etree import ElementTree as ET

from app.lyrics.text import SYLLABIC, parse_syllables
from app.scoreimport.musicxml import add_lyric, attack_notes, find_measure, music_fingerprint, parts_by_id


@dataclass(frozen=True)
class LyricLane:
    """One part's typed lyric line over measures `measure_start`..`measure_end`.

    `omit` lists `(measure, attack index)` pairs that carry the previous
    syllable instead of a new one. `syllabic_overrides` replaces the
    parsed syllabic value at a syllable index.
    """

    part_id: str
    measure_start: int
    measure_end: int
    words: str
    omit: frozenset[tuple[int, int]] = frozenset()
    syllabic_overrides: dict[int, str] = field(default_factory=dict)


def lane_targets(
    part: ET.Element, lane: LyricLane, *, skip_tie_continuations: bool = False
) -> list[tuple[int, int, ET.Element]]:
    """The lane's `(measure, onset, note)` attacks, minus omitted ones."""
    targets = []
    found = set()
    for number in range(lane.measure_start, lane.measure_end + 1):
        measure = find_measure(part, number)
        for index, (onset, note) in enumerate(attack_notes(measure, skip_tie_continuations=skip_tie_continuations)):
            if (number, index) in lane.omit:
                found.add((number, index))
            else:
                targets.append((number, onset, note))
    if found != set(lane.omit):
        raise ValueError(f"Part {lane.part_id}: omitted attacks not found: {sorted(set(lane.omit) - found)}")
    return targets


def apply_lyric_lanes(
    root: ET.Element,
    lanes: list[LyricLane],
    *,
    separator: str = "|",
    skip: str | None = "_",
    skip_tie_continuations: bool = False,
) -> list[dict]:
    """Add each lane's syllables to its part's attacks, checking every lane first.

    Nothing is written unless every lane's syllable slots match its
    attacks and no attack is claimed twice. A `skip` slot consumes an
    attack without writing a lyric. Afterwards every part is checked to
    differ from before only in lyrics. Returns one report row per lane.
    """
    parts = parts_by_id(root)
    before = {part_id: music_fingerprint(part) for part_id, part in parts.items()}
    planned = []
    claimed: set[tuple[str, int, int]] = set()
    report = []
    for lane in lanes:
        if lane.part_id not in parts:
            raise ValueError(f"Unknown part {lane.part_id}")
        if lane.measure_end < lane.measure_start:
            raise ValueError(f"Empty measure range {lane.measure_start}-{lane.measure_end}")
        slots = parse_syllables(lane.words, separator=separator, skip=skip)
        targets = lane_targets(parts[lane.part_id], lane, skip_tie_continuations=skip_tie_continuations)
        where = f"{lane.part_id} m{lane.measure_start}-{lane.measure_end}"
        if len(slots) != len(targets):
            raise ValueError(f"{where}: {len(slots)} syllable slots for {len(targets)} attacks")
        for index, kind in lane.syllabic_overrides.items():
            if not 0 <= index < len(slots) or slots[index][0] is None or kind not in SYLLABIC:
                raise ValueError(f"{where}: invalid syllabic override {index}={kind!r}")
            slots[index] = (slots[index][0], kind)
        for number, onset, _note in targets:
            identity = (lane.part_id, number, onset)
            if identity in claimed:
                raise ValueError(f"Attack claimed by two lanes: {identity}")
            claimed.add(identity)
        planned.append((targets, slots))
        report.append({"part_id": lane.part_id, "measures": [lane.measure_start, lane.measure_end],
                       "attacks": len(targets), "lyrics": sum(text is not None for text, _ in slots)})
    for targets, slots in planned:
        for (_number, _onset, note), (text, kind) in zip(targets, slots):
            if text is not None:
                add_lyric(note, text, kind)
    for part_id, part in parts.items():
        if music_fingerprint(part) != before[part_id]:
            raise ValueError(f"Music changed in part {part_id}")
    return report


def xml_note_at(measure: ET.Element, quarter_offset: float, divisions: int) -> ET.Element:
    """The top attack in a raw measure at a music21 measure-local offset."""
    tick = round(quarter_offset * divisions)
    if abs(quarter_offset * divisions - tick) > 1e-5:
        raise ValueError(f"Offset {quarter_offset} is not a whole number of divisions in m{measure.get('number')}")
    attacks = dict(attack_notes(measure))
    if tick not in attacks:
        raise ValueError(f"No note at tick {tick} in m{measure.get('number')}")
    return attacks[tick]


def xml_notes_for_onsets(raw_part: ET.Element, parsed_part, onsets, divisions: int) -> list[tuple[int, int, ET.Element]]:
    """Map music21 `LyricOnset`s (see `app.lyrics.aligned`) to raw XML notes.

    Lets onset selection run in music21 (slurs, ties, top line) while the
    lyrics are written into the original file, so every other byte of the
    music survives a round trip that music21's writer would not keep.
    """
    result = []
    for onset in onsets:
        number = onset.measure
        local = float(onset.element.getOffsetInHierarchy(parsed_part.measure(number)))
        note = xml_note_at(find_measure(raw_part, number), local, divisions)
        result.append((number, round(local * divisions), note))
    return result


_PART = re.compile(r'<part id="([^"]+)">.*?</part>', re.DOTALL)
_MEASURE = re.compile(r'<measure number="([^"]+)"[^>]*>.*?</measure>', re.DOTALL)
_LYRIC = re.compile(r"<lyric\b[^>]*>.*?</lyric>", re.DOTALL)
_TEXT = re.compile(r"<text>(.*?)</text>", re.DOTALL)


def lyric_positions(xml: str) -> dict[tuple[str, str, int], tuple[int, int, str]]:
    """Text span of each lyric, keyed by (part id, measure label, index in measure)."""
    positions = {}
    for part in _PART.finditer(xml):
        for measure in _MEASURE.finditer(part.group()):
            for index, lyric in enumerate(_LYRIC.finditer(measure.group())):
                matches = list(_TEXT.finditer(lyric.group()))
                if len(matches) > 1:
                    raise ValueError("One lyric element has multiple text elements")
                if not matches:
                    continue
                base = part.start() + measure.start() + lyric.start()
                key = (part.group(1), measure.group(1), index)
                if key in positions:
                    raise ValueError(f"Duplicate lyric address: {key}")
                positions[key] = (base + matches[0].start(1), base + matches[0].end(1), matches[0].group(1))
    return positions


def correct_lyrics(source: bytes, corrections: list[dict]) -> bytes:
    """Replace addressed lyric texts, leaving every other byte as it was.

    Each correction has `part_id`, `measure`, `lyric_index` (zero-based
    within the measure), the `old` text it expects and the `new` text.
    """
    if not corrections:
        raise ValueError("No corrections")
    xml = source.decode("utf-8")
    positions = lyric_positions(xml)
    replacements = []
    seen = set()
    for correction in corrections:
        key = (correction["part_id"], str(correction["measure"]), correction["lyric_index"])
        if key in seen:
            raise ValueError(f"Duplicate correction: {key}")
        seen.add(key)
        if key not in positions:
            raise ValueError(f"Lyric address missing: {key}")
        start, end, old = positions[key]
        if old != correction["old"]:
            raise ValueError(f"At {key}, expected {correction['old']!r}, found {old!r}")
        new = correction["new"]
        if not new or any(char in new for char in "<&>"):
            raise ValueError(f"Invalid replacement lyric at {key}")
        replacements.append((start, end, new))
    for start, end, new in sorted(replacements, reverse=True):
        xml = xml[:start] + new + xml[end:]
    candidate = xml.encode("utf-8")
    before, after = ET.fromstring(source), ET.fromstring(candidate)
    if len(before.findall(".//lyric")) != len(after.findall(".//lyric")):
        raise ValueError("Lyric element count changed")
    if music_fingerprint(before) != music_fingerprint(after):
        raise ValueError("Correction changed content outside lyric elements")
    return candidate
