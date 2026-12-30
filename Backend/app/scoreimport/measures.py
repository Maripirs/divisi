"""Measure labels, printed page/system maps, and OMR measure merges."""

from __future__ import annotations

import re
from copy import deepcopy
from fractions import Fraction
from xml.etree import ElementTree as ET

from app.scoreimport.musicxml import divisions

_PART = re.compile(r'<part id="([^"]+)">.*?</part>', re.DOTALL)
_MEASURE_OPEN = re.compile(r'<measure\s+number="(\d+)"([^>]*)>')


def printed_labels(source_measure_count: int, uncounted: dict[int, str]) -> dict[int, tuple[str, bool]]:
    """Map source measures 1..N to printed labels.

    `uncounted` names source measures that do not advance the printed
    count (pickups, alternate endings) and the label each one carries;
    they become implicit measures. Returns `{source: (label, implicit)}`.
    """
    unknown = set(uncounted) - set(range(1, source_measure_count + 1))
    if unknown:
        raise ValueError(f"Uncounted measures outside the source: {sorted(unknown)}")
    mapping: dict[int, tuple[str, bool]] = {}
    printed = 0
    for number in range(1, source_measure_count + 1):
        if number in uncounted:
            mapping[number] = (uncounted[number], True)
        else:
            printed += 1
            mapping[number] = (str(printed), False)
    return mapping


def relabel_measures(source: bytes, mapping: dict[int, tuple[str, bool]]) -> bytes:
    """Rewrite measure numbers and implicit flags, nothing else.

    Every part must number its measures 1..N in order. The edit is made
    on the text so every other byte of the file is kept, and the result is
    checked to differ from the source only in measure attributes.
    """
    xml = source.decode("utf-8")
    expected = list(range(1, len(mapping) + 1))
    replacements = []
    parts = 0
    for part in _PART.finditer(xml):
        matches = list(_MEASURE_OPEN.finditer(part.group()))
        if [int(m.group(1)) for m in matches] != expected:
            raise ValueError(f"Unexpected measure sequence in part {part.group(1)}")
        parts += 1
        for measure in matches:
            label, implicit = mapping[int(measure.group(1))]
            attributes = measure.group(2)
            if "implicit=" in attributes:
                raise ValueError("Source already marks implicit measures")
            opening = f'<measure number="{label}"' + (' implicit="yes"' if implicit else "") + attributes + ">"
            replacements.append((part.start() + measure.start(), part.start() + measure.end(), opening))
    if not parts:
        raise ValueError("Source has no parts")
    for start, end, opening in reversed(replacements):
        xml = xml[:start] + opening + xml[end:]
    candidate = xml.encode("utf-8")

    before, after = ET.fromstring(source), ET.fromstring(candidate)
    for root in (before, after):
        for measure in root.iter("measure"):
            measure.attrib.pop("number", None)
            measure.attrib.pop("implicit", None)
    if ET.tostring(before) != ET.tostring(after):
        raise ValueError("Relabelling changed score content outside measure labels")
    return candidate


def shift_measure_numbers(part: ET.Element, offset: int) -> None:
    """Add `offset` to every numeric measure label in a part."""
    for measure in part.findall("measure"):
        label = measure.get("number", "")
        if not label.isdigit():
            raise ValueError(f"Cannot shift non-numeric measure label {label!r}")
        measure.set("number", str(int(label) + offset))


def system_measure_map(
    page_systems: dict[int, list[int]], *, first_measure: int = 1, first_printed: int = 1
) -> list[dict]:
    """Printed page/system rows from each system's measure count.

    `page_systems` maps a PDF page to its systems' measure counts, in page
    order. `first_measure` is the score's label for the first measure (it
    differs from the printed number when one file holds several songs).
    """
    pages = list(page_systems)
    if pages != sorted(pages) or len(set(pages)) != len(pages):
        raise ValueError("Pages must be unique and in order")
    rows, measure, printed = [], first_measure, first_printed
    for page in pages:
        for system, count in enumerate(page_systems[page], 1):
            if count < 1:
                raise ValueError(f"Page {page} system {system} has no measures")
            rows.append({
                "page": page, "system": system,
                "measure_start": measure, "measure_end": measure + count - 1,
                "printed_measure_start": printed, "printed_measure_end": printed + count - 1,
            })
            measure += count
            printed += count
    return rows


def check_contiguous(rows: list[dict]) -> None:
    """Raise unless measure ranges follow one another with no gap or overlap."""
    for before, after in zip(rows, rows[1:]):
        if before["measure_end"] + 1 != after["measure_start"]:
            raise ValueError(f"Measure ranges {before['measure_start']}-{before['measure_end']} "
                             f"and {after['measure_start']}-{after['measure_end']} are not contiguous")


def rescale_durations(measure: ET.Element, factor: Fraction) -> None:
    """Multiply every duration in a measure by `factor` (divisions change)."""
    for element in measure.iter():
        if element.tag in ("note", "backup", "forward"):
            duration = element.find("duration")
            if duration is None:
                continue
            value = Fraction(int(duration.text)) * factor
            if value.denominator != 1:
                raise ValueError(f"Duration {duration.text} cannot be expressed in the target divisions")
            duration.text = str(value.numerator)


def merge_measures(target: ET.Element, source: ET.Element, first: int, last: int) -> list[int]:
    """Copy measures `first`..`last` of `source` over the same labels in `target`.

    Both are `<part>` elements. A measure missing from `target` is
    appended in order, which is how an OMR transcription fills in bars a
    shorter distributed file lacks. Durations are rescaled when the parts
    use different divisions; a copied measure's own `<divisions>` is
    dropped and the replaced measure's, if any, kept. Returns the labels
    copied.
    """
    factor = Fraction(divisions(target), divisions(source))
    existing = {m.get("number"): m for m in target.findall("measure")}
    copied = []
    for number in range(first, last + 1):
        matches = [m for m in source.findall("measure") if m.get("number") == str(number)]
        if len(matches) != 1:
            raise ValueError(f"Source part {source.get('id')} lacks measure {number}")
        measure = deepcopy(matches[0])
        for attributes in measure.findall("attributes"):
            for element in attributes.findall("divisions"):
                attributes.remove(element)
            if len(attributes) == 0:
                measure.remove(attributes)
        if factor != 1:
            rescale_durations(measure, factor)
        old = existing.get(str(number))
        kept = old.find("attributes/divisions") if old is not None else None
        if kept is not None:
            attributes = measure.find("attributes")
            if attributes is None:
                attributes = ET.Element("attributes")
                measure.insert(0, attributes)
            attributes.insert(0, deepcopy(kept))
        if old is not None:
            index = list(target).index(old)
            target.remove(old)
            target.insert(index, measure)
        else:
            labels = [m.get("number") for m in target.findall("measure")]
            if labels and labels[-1].isdigit() and int(labels[-1]) != number - 1:
                raise ValueError(f"Measure {number} would not follow {labels[-1]} in {target.get('id')}")
            target.append(measure)
        copied.append(number)
    return copied
