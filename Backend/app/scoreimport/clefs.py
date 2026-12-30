"""Give each choir part the clef of its voice.

OCR misses the small 8 under a tenor's treble clef on some systems, so a
linked Tenor part can switch between treble and treble 8vb from system to
system. Audiveris writes `<pitch>` from the staff position under the clef
it read: under a missed 8vb every note comes out an octave above the
sounding pitch the app plays and draws. Snapping the clef back therefore
also moves those notes down an octave, but only when that brings them
closer to the part's range (from its correctly read systems, else a
typical range for the voice).

A clef change in the middle of a system is taken to be the engraver's and
that system is left as printed.
"""

from __future__ import annotations

import statistics
from copy import deepcopy
from dataclasses import dataclass
from xml.etree import ElementTree as ET

from app.scoreimport.linking import VOICE_NAMES, clef_name, label_names, octave_variants, staff_count
from app.scoreimport.musicxml import is_new_system, midi, put_attribute

STANDARD_CLEFS = {"Soprano": "G2", "Alto": "G2", "Tenor": "G2-1", "Bass": "F4"}
TYPICAL_MEDIANS = {"Soprano": 69, "Alto": 64, "Tenor": 57, "Bass": 50}
_MIN_REFERENCE_NOTES = 8


@dataclass(frozen=True)
class ClefChange:
    """One system of a part whose clef was replaced."""

    part_id: str
    part_name: str
    first_measure: str
    last_measure: str
    old: str | None
    new: str
    semitones: int = 0


@dataclass(frozen=True)
class ClefReport:
    changes: tuple[ClefChange, ...]
    kept: tuple[str, ...]


def voice_of(name: str | None) -> str | None:
    """'Soprano', 'Alto', 'Tenor' or 'Bass' for a part name, else None."""
    names = label_names(name)
    return names[0] if len(names) == 1 and names[0] in VOICE_NAMES else None


def make_clef(name: str) -> ET.Element:
    """A `<clef>` element from a name like 'G2' or 'G2-1'."""
    clef = ET.Element("clef")
    ET.SubElement(clef, "sign").text = name[0]
    ET.SubElement(clef, "line").text = name[1]
    if len(name) > 2:
        ET.SubElement(clef, "clef-octave-change").text = str(int(name[2:]))
    return clef


def _octave(name: str | None) -> int:
    return int(name[2:]) if name and len(name) > 2 else 0


def _systems(part: ET.Element) -> list[list[ET.Element]]:
    systems: list[list[ET.Element]] = []
    for measure in part.findall("measure"):
        if not systems or is_new_system(measure):
            systems.append([])
        systems[-1].append(measure)
    return systems


def _leading_clefs(measure: ET.Element) -> list[tuple[ET.Element, ET.Element]]:
    """(attributes, clef) pairs before the measure's first note."""
    found = []
    for item in measure:
        if item.tag == "note":
            break
        if item.tag == "attributes":
            found.extend((item, clef) for clef in item.findall("clef"))
    return found


def _inner_clefs(system: list[ET.Element]) -> bool:
    """Whether the system changes clef after its start."""
    leading = {id(clef) for _, clef in _leading_clefs(system[0])}
    return any(id(clef) not in leading for measure in system for clef in measure.iter("clef"))


def _pitched(system: list[ET.Element]) -> list[ET.Element]:
    return [note for measure in system for note in measure.findall("note")
            if note.find("pitch") is not None and note.find("grace") is None]


def _transpose(notes: list[ET.Element], semitones: int) -> None:
    for note in notes:
        octave = note.find("pitch/octave")
        octave.text = str(int(octave.text) + semitones // 12)


def snap_part(part: ET.Element, voice: str, name: str = "") -> tuple[list[ClefChange], list[str]]:
    """Snap one single-staff part in place; returns changes and kept systems."""
    standard = STANDARD_CLEFS[voice]
    systems = _systems(part)
    current: str | None = None
    plan = []
    for system in systems:
        leading = _leading_clefs(system[0])
        start = clef_name(leading[-1][1]) if leading else current
        inner = _inner_clefs(system)
        plan.append((system, start, inner))
        for measure in system:
            for clef in measure.iter("clef"):
                current = clef_name(clef)

    reference = [midi(n) for system, start, inner in plan if start == standard and not inner
                 for n in _pitched(system)]
    target = statistics.median(reference) if len(reference) >= _MIN_REFERENCE_NOTES else TYPICAL_MEDIANS[voice]

    changes, kept = [], []
    previous_end: str | None = None
    for index, (system, start, inner) in enumerate(plan):
        first, last = system[0].get("number"), system[-1].get("number")
        if inner:
            kept.append(f"{name or part.get('id')} measures {first}-{last}")
            if start != standard:
                if not _leading_clefs(system[0]) and start:
                    put_attribute(system[0], make_clef(start))
                for measure in system:
                    for clef in measure.iter("clef"):
                        previous_end = clef_name(clef)
                continue
        shift = 0
        if start != standard and not inner and octave_variants(start, standard):
            notes = _pitched(system)
            if notes:
                median = statistics.median(midi(n) for n in notes)
                candidate = 12 * (_octave(standard) - _octave(start))
                if abs(median + candidate - target) < abs(median - target):
                    shift = candidate
                    _transpose(notes, shift)
        for attributes, clef in _leading_clefs(system[0]):
            attributes.remove(clef)
            if len(attributes) == 0:
                system[0].remove(attributes)
        if index == 0 or previous_end != standard:
            put_attribute(system[0], make_clef(standard))
        if start != standard:
            changes.append(ClefChange(part.get("id"), name, first, last, start, standard, shift))
        previous_end = standard
        if inner:
            for measure in system:
                for clef in measure.iter("clef"):
                    previous_end = clef_name(clef)
    return changes, kept


def snap_clefs(root: ET.Element) -> tuple[ET.Element, ClefReport]:
    """Snap every Soprano/Alto/Tenor/Bass part (by part name); returns a new root."""
    root = deepcopy(root)
    names = {sp.get("id"): (sp.findtext("part-name") or "").strip() for sp in root.iter("score-part")}
    changes: list[ClefChange] = []
    kept: list[str] = []
    for part in root.findall("part"):
        name = names.get(part.get("id"), "")
        voice = voice_of(name)
        if voice is None or staff_count(part) > 1:
            continue
        part_changes, part_kept = snap_part(part, voice, name)
        changes.extend(part_changes)
        kept.extend(part_kept)
    return root, ClefReport(tuple(changes), tuple(kept))
