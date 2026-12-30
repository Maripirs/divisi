"""Link one voice's staves across systems into one part.

Audiveris names each part from the instrument label at the start of a
system and links systems by that name. Labels change ("SOPRANO", then
"S.") and OCR mangles them ("31", "Vin."), so one voice ends up spread over
several exported parts, each padded with rests where it is absent. It
marks a part whose staff a system does not print with
`<staff-details print-object="no">` at the system's first measure.

Here every system's printed single staves, top to bottom, are mapped onto
lanes: the voices of the fullest system. A system with fewer staves either
drops resting voices or prints condensed staves (SA, TB) that cover a run
of neighbouring lanes and are split into one line per lane. The mapping
weighs clef, pitch range, chords, lyrics, the part's label and which lane
the same exported part takes in full systems. Parts with several staves
(piano) are kept whole.
"""

from __future__ import annotations

import re
import statistics
from collections import Counter
from copy import deepcopy
from dataclasses import dataclass, field
from xml.etree import ElementTree as ET

from app.scoreimport.musicxml import is_new_system, keyed_measures, midi, note_events, put_attribute
from app.scoreimport.parts import split_measure

VOICE_NAMES = ("Soprano", "Alto", "Tenor", "Bass")
_LETTERS = dict(zip("SATB", VOICE_NAMES))
_WORDS = {
    "soprano": "Soprano", "sopr": "Soprano", "sop": "Soprano", "s": "Soprano",
    "alto": "Alto", "alt": "Alto", "a": "Alto",
    "tenor": "Tenor", "ten": "Tenor", "t": "Tenor",
    "bass": "Bass", "bs": "Bass", "b": "Bass",
    "baritone": "Baritone", "bar": "Baritone",
    "mezzo": "Mezzo-soprano", "mezzosoprano": "Mezzo-soprano", "voice": "Voice", "solo": "Solo",
    "violin": "Violin", "vln": "Violin", "vn": "Violin", "vin": "Violin", "vl": "Violin",
    "viola": "Viola", "vla": "Viola", "cello": "Cello", "vc": "Cello",
    "flute": "Flute", "fl": "Flute", "oboe": "Oboe", "ob": "Oboe",
    "clarinet": "Clarinet", "cl": "Clarinet", "horn": "Horn", "hn": "Horn",
    "trumpet": "Trumpet", "tpt": "Trumpet",
    "piano": "Piano", "pno": "Piano", "pf": "Piano", "organ": "Organ", "org": "Organ",
}
_GENERIC = {"Voice", "Solo"}
_STATE_TAGS = ("divisions", "key", "time", "clef")
_MAX_DESKS = 4


def label_names(label: str | None) -> tuple[str, ...]:
    """Canonical names a printed part label stands for, top to bottom.

    "SOPRANO" and "S." give ("Soprano",), "SA" and "Soprano/Alto" give
    ("Soprano", "Alto"), "Vln." and its OCR form "Vin." give ("Violin",).
    Desk numbers are dropped ("A1" is Alto). Unreadable labels give ().
    """
    text = (label or "").strip()
    if re.fullmatch(r"[SATB]{2,4}", text):
        return tuple(_LETTERS[c] for c in text)
    names = []
    for token in re.split(r"[/&+,]|\band\b", text, flags=re.IGNORECASE):
        word = re.sub(r"[^a-z]", "", token.lower())
        if word in _WORDS:
            names.append(_WORDS[word])
        elif token.strip():
            return ()
    return tuple(names)


def clef_name(clef: ET.Element | None) -> str | None:
    """'G2', 'G2-1' (treble 8vb), 'F4' and so on."""
    if clef is None:
        return None
    octave = clef.findtext("clef-octave-change")
    name = f"{clef.findtext('sign')}{clef.findtext('line') or ''}"
    return name + (f"{int(octave):+d}" if octave and int(octave) else "")


def octave_variants(a: str | None, b: str | None) -> bool:
    """True when two clefs differ only by an octave mark (G2 and G2-1)."""
    if not a or not b or a == b:
        return False
    return re.split(r"[+-]", a)[0] == re.split(r"[+-]", b)[0]


@dataclass(frozen=True)
class System:
    index: int
    measures: tuple[str, ...]
    new_page: bool


@dataclass
class _Segment:
    part_id: str
    system: int
    label: str
    clef: str | None
    pitches: list[int]
    tops: list[int]
    bottoms: list[int]
    poly: float
    lyric_density: float

    @property
    def median(self) -> float | None:
        return statistics.median(self.pitches) if self.pitches else None


@dataclass
class _Lane:
    index: int
    clefs: Counter = field(default_factory=Counter)
    pitches: list[int] = field(default_factory=list)
    poly: list[float] = field(default_factory=list)
    lyrics: list[float] = field(default_factory=list)
    parts: Counter = field(default_factory=Counter)

    @property
    def clef(self) -> str | None:
        return self.clefs.most_common(1)[0][0] if self.clefs else None

    @property
    def median(self) -> float | None:
        return statistics.median(self.pitches) if self.pitches else None


@dataclass(frozen=True)
class LinkedSegment:
    """One system of a linked part: where its measures came from."""

    system: int
    first_measure: str
    last_measure: str
    source_part: str | None
    desk: int = 0
    desks: int = 1


@dataclass(frozen=True)
class LinkedPart:
    id: str
    name: str
    source_parts: tuple[str, ...]
    segments: tuple[LinkedSegment, ...]
    kept_whole: bool = False


@dataclass(frozen=True)
class UncertainSystem:
    """A system whose staves could be mapped onto the voices another way
    at almost the same cost, so a person should check it."""

    system: int
    first_measure: str
    last_measure: str
    staves: int
    lanes: int


@dataclass(frozen=True)
class LinkReport:
    """What `link_parts` merged, for the Review page and for logs."""

    parts: tuple[LinkedPart, ...]
    notes: tuple[str, ...]
    uncertain: tuple[UncertainSystem, ...] = ()

    @property
    def changed(self) -> bool:
        return any(len(part.source_parts) > 1 or any(s.desks > 1 for s in part.segments)
                   for part in self.parts)


def find_systems(root: ET.Element) -> list[System]:
    """Systems as runs of measure numbers, from `<print new-system|new-page>`."""
    parts = root.findall("part")
    if not parts:
        raise ValueError("Score has no parts")
    spine = max(parts, key=lambda p: len(p.findall("measure")))
    numbers = list(keyed_measures(spine))
    starts: dict[str, bool] = {numbers[0]: False}
    for part in parts:
        for key, measure in keyed_measures(part).items():
            if is_new_system(measure):
                page = measure.find("print").get("new-page") == "yes"
                starts[key] = starts.get(key, False) or page
    systems, current = [], []
    for number in numbers:
        if number in starts and current:
            systems.append(current)
            current = []
        current.append(number)
    systems.append(current)
    return [System(i, tuple(run), starts.get(run[0], False)) for i, run in enumerate(systems)]


def staff_count(part: ET.Element) -> int:
    return max([int(s.text) for s in part.iter("staves")] or [1])


def _visibility(part: ET.Element, systems: list[System]) -> list[bool]:
    """Whether each system prints this part's staff.

    Uses Audiveris's `staff-details print-object` at the system's first
    measure, carried forward when absent; a score without any falls back
    to "has a pitched note in the system".
    """
    measures = keyed_measures(part)
    marked = part.find("measure/attributes/staff-details[@print-object]") is not None
    shown, result = True, []
    for system in systems:
        if marked:
            first = measures.get(system.measures[0])
            details = first.find("attributes/staff-details[@print-object]") if first is not None else None
            if details is not None:
                shown = details.get("print-object") != "no"
            result.append(shown)
        else:
            result.append(any(m.find("note/pitch") is not None
                              for n in system.measures if (m := measures.get(n)) is not None))
    return result


def _states(part: ET.Element) -> dict[str, dict[str, ET.Element]]:
    """Attributes in effect at the start of each measure (before its own)."""
    state: dict[str, ET.Element] = {}
    result = {}
    for key, measure in keyed_measures(part).items():
        result[key] = dict(state)
        for attributes in measure.findall("attributes"):
            for tag in _STATE_TAGS:
                element = attributes.find(tag)
                if element is not None:
                    state[tag] = element
    return result


def _clef_at_start(measure: ET.Element, inherited: ET.Element | None) -> str | None:
    clef = inherited
    for item in measure:
        if item.tag == "note":
            break
        if item.tag == "attributes" and item.find("clef") is not None:
            clef = item.find("clef")
    return clef_name(clef)


def _segment(part: ET.Element, label: str, system: System, states: dict) -> _Segment:
    measures = keyed_measures(part)
    pitches, tops, bottoms, lyrics = [], [], [], 0
    onsets = poly = 0
    first = measures.get(system.measures[0])
    clef = _clef_at_start(first, states.get(system.measures[0], {}).get("clef")) if first is not None else None
    for number in system.measures:
        measure = measures.get(number)
        if measure is None:
            continue
        at: dict[int, list[int]] = {}
        for onset, note in note_events(measure):
            if note.find("pitch") is None or note.find("grace") is not None:
                continue
            at.setdefault(onset, []).append(midi(note))
            lyrics += any((l.findtext("text") or "").strip() for l in note.findall("lyric"))
        for values in at.values():
            onsets += 1
            poly += len(set(values)) > 1
            pitches.extend(values)
            tops.append(max(values))
            bottoms.append(min(values))
    return _Segment(part.get("id"), system.index, label, clef, pitches, tops, bottoms,
                    poly / onsets if onsets else 0.0, lyrics / onsets if onsets else 0.0)


def _clef_cost(clef: str | None, lane_clef: str | None) -> float:
    if not clef or not lane_clef or clef == lane_clef:
        return 0.0
    return 1.0 if octave_variants(clef, lane_clef) else 2.5


def _pitch_cost(value: float | None, lane: _Lane, clef: str | None) -> float:
    target = lane.median
    if value is None or target is None:
        return 0.0
    gap = abs(value - target)
    if octave_variants(clef, lane.clef):
        gap = min(gap, abs(gap - 12))
    return min(gap / 5, 3.0)


def _cost(segment: _Segment, run: list[_Lane], label_hint: dict[str, Counter]) -> float:
    names = label_names(segment.label)
    if len(run) == 1:
        lane = run[0]
        cost = _clef_cost(segment.clef, lane.clef) + _pitch_cost(segment.median, lane, segment.clef)
        lane_poly = statistics.mean(lane.poly) if lane.poly else 0.0
        cost += max(0.0, segment.poly - lane_poly - 0.15) * 8
        lane_lyrics = statistics.mean(lane.lyrics) if lane.lyrics else 0.0
        if lane_lyrics < 0.1 and segment.lyric_density >= 0.2:
            cost += 3.0
        elif lane_lyrics > 0.3 and segment.lyric_density < 0.05 and len(segment.tops) >= 8:
            cost += 1.5
        if lane.parts.get(segment.part_id):
            cost -= 0.3
        if len(names) > 1:
            cost += 2.0
        elif len(names) == 1 and names[0] not in _GENERIC and label_hint.get(names[0]):
            share = label_hint[names[0]][lane.index] / sum(label_hint[names[0]].values())
            cost -= 1.5 * share
        return cost
    top, bottom = run[0], run[-1]
    cost = 0.5 * len(run)
    cost += min(_clef_cost(segment.clef, lane.clef) for lane in run)
    tops = statistics.median(segment.tops) if segment.tops else None
    bottoms = statistics.median(segment.bottoms) if segment.bottoms else None
    cost += (_pitch_cost(tops, top, segment.clef) + _pitch_cost(bottoms, bottom, segment.clef)) / 2
    if len(names) == len(run):
        cost -= 2.0
    else:
        cost += max(0.0, 0.3 - segment.poly) * 6 + (1.0 if len(names) == 1 else 0.0)
    return cost


def _mappings(count: int, lanes: int):
    """Every order-preserving way to put `count` staves on runs of lanes."""
    def place(staff: int, lane: int):
        if staff == count:
            yield []
            return
        for start in range(lane, lanes):
            for end in range(start + 1, min(lanes, start + _MAX_DESKS) + 1):
                if lanes - end < count - staff - 1:
                    break
                for rest in place(staff + 1, end):
                    yield [(start, end)] + rest
    yield from place(0, 0)


def _rest_measure(template: ET.Element, length: int) -> ET.Element:
    """A whole-measure rest shaped like `template`, keeping its print and time attributes, not its clef."""
    result = ET.Element("measure", template.attrib)
    for child in template:
        if child.tag == "print":
            result.append(deepcopy(child))
        elif child.tag == "attributes":
            kept = [deepcopy(item) for item in child if item.tag in ("divisions", "key", "time")]
            if kept:
                ET.SubElement(result, "attributes").extend(kept)
    rest = ET.SubElement(result, "note")
    ET.SubElement(rest, "rest", measure="yes")
    ET.SubElement(rest, "duration").text = str(length)
    ET.SubElement(rest, "voice").text = "1"
    for child in template:
        if child.tag == "barline":
            result.append(deepcopy(child))
    return result


def measure_length(measure: ET.Element) -> int:
    """The measure's filled length in divisions (longest voice)."""
    end = 0
    for onset, note in note_events(measure):
        end = max(end, onset + int(note.findtext("duration") or 0))
    return end


def _strip_print_object(measure: ET.Element) -> None:
    for attributes in measure.findall("attributes"):
        for details in attributes.findall("staff-details"):
            if details.get("print-object") is not None and len(details) == 0:
                attributes.remove(details)
        if len(attributes) == 0:
            measure.remove(attributes)


def _same(a: ET.Element | None, b: ET.Element | None) -> bool:
    if a is None or b is None:
        return a is b
    return ET.canonicalize(ET.tostring(a, encoding="unicode"), strip_text=True) == \
        ET.canonicalize(ET.tostring(b, encoding="unicode"), strip_text=True)


def _lane_names(lanes: list[_Lane], votes: list[Counter], vocal: list[bool]) -> list[str]:
    names: list[str | None] = []
    for lane, vote in zip(lanes, votes):
        specific = Counter({n: w for n, w in vote.items() if n not in _GENERIC})
        best = specific.most_common(1) or vote.most_common(1)
        names.append(best[0][0] if best else None)
    # Unnamed or generic vocal lanes take the free SATB names by clef, top down.
    free = [n for n in VOICE_NAMES if n not in names]
    for i, lane in enumerate(lanes):
        if not vocal[i] or (names[i] and names[i] not in _GENERIC):
            continue
        clef = lane.clef or ""
        wanted = ("Tenor",) if clef.startswith("G2-") else ("Bass",) if clef.startswith("F") else ("Soprano", "Alto")
        pick = next((n for n in free if n in wanted), None)
        if pick:
            names[i] = pick
            free.remove(pick)
    final = [n or f"Part {i + 1}" for i, n in enumerate(names)]
    counts = Counter(final)
    seen: Counter = Counter()
    for i, name in enumerate(final):
        if counts[name] > 1:
            seen[name] += 1
            final[i] = f"{name} {seen[name]}"
    return final


def link_parts(root: ET.Element) -> tuple[ET.Element, LinkReport]:
    """Merge the exported parts that hold one voice; returns a new root.

    The input is not modified. Single-staff parts are rebuilt lane by lane
    (systems where a lane is not printed become measure rests); parts with
    several staves are copied unchanged. Part groups are dropped, since
    they no longer match the parts.
    """
    root = deepcopy(root)
    systems = find_systems(root)
    parts = root.findall("part")
    labels = {sp.get("id"): (sp.findtext("part-name") or "").strip() for sp in root.iter("score-part")}
    multi = [p for p in parts if staff_count(p) > 1]
    single = [p for p in parts if staff_count(p) == 1]
    visible = {p.get("id"): _visibility(p, systems) for p in single}
    states = {p.get("id"): _states(p) for p in parts}
    by_id = {p.get("id"): p for p in parts}
    keyed = {p.get("id"): keyed_measures(p) for p in parts}

    staves: list[list[_Segment]] = []
    for system in systems:
        staves.append([_segment(p, labels.get(p.get("id"), ""), system, states[p.get("id")])
                       for p in single if visible[p.get("id")][system.index]])
    width = max((len(s) for s in staves), default=0)
    lanes = [_Lane(i) for i in range(width)]
    full = [i for i, s in enumerate(staves) if len(s) == width and width]
    label_hint: dict[str, Counter] = {}
    for i in full:
        for lane, segment in zip(lanes, staves[i]):
            if segment.clef:
                lane.clefs[segment.clef] += 1
            lane.pitches.extend(segment.pitches)
            if segment.pitches:
                lane.poly.append(segment.poly)
                lane.lyrics.append(segment.lyric_density)
            lane.parts[segment.part_id] += 1
            names = label_names(segment.label)
            if len(names) == 1:
                label_hint.setdefault(names[0], Counter())[lane.index] += 1

    notes: list[str] = []
    uncertain: list[UncertainSystem] = []
    assignment: list[list[tuple[int, int]]] = []
    for system, segments in zip(systems, staves):
        if len(segments) == width:
            assignment.append([(i, i + 1) for i in range(width)])
            continue
        if not segments:
            assignment.append([])
            continue
        # A small charge per lane skipped above the top staff: a lone staff is usually the top voice.
        scored = sorted(
            (sum(_cost(seg, lanes[a:b], label_hint) for seg, (a, b) in zip(segments, mapping))
             + 0.1 * mapping[0][0], mapping)
            for mapping in _mappings(len(segments), width)
        )
        best_cost, best = scored[0]
        assignment.append(best)
        if len(scored) > 1 and scored[1][0] - best_cost < 0.75:
            uncertain.append(UncertainSystem(system.index, _label(system.measures[0]),
                                             _label(system.measures[-1]), len(segments), width))
            notes.append(f"System {system.index + 1} (measures {_label(system.measures[0])}-"
                         f"{_label(system.measures[-1])}): "
                         f"{len(segments)} of {width} staves placed with low confidence")

    votes = [Counter() for _ in lanes]
    for segments, mapping in zip(staves, assignment):
        for segment, (a, b) in zip(segments, mapping):
            names = label_names(segment.label)
            weight = 2 if len(segment.label.strip(". ")) > 3 else 1
            if b - a == 1 and len(names) == 1:
                votes[a][names[0]] += weight
            elif len(names) == b - a:
                for offset, name in enumerate(names):
                    votes[a + offset][name] += weight
    vocal = [bool(lane.lyrics) and statistics.mean(lane.lyrics) >= 0.15 for lane in lanes]
    lane_names = _lane_names(lanes, votes, vocal)

    rebuilt: list[tuple[list[ET.Element], LinkedPart, str | None]] = []
    for lane, name in zip(lanes, lane_names):
        measures: list[ET.Element] = []
        state: dict[str, ET.Element] = {}
        segments_report: list[LinkedSegment] = []
        sources: list[str] = []
        for system, segments, mapping in zip(systems, staves, assignment):
            source, desk, desks = None, 0, 1
            for segment, (a, b) in zip(segments, mapping):
                if a <= lane.index < b:
                    source, desk, desks = segment.part_id, lane.index - a, b - a
            if source and source not in sources:
                sources.append(source)
            segments_report.append(LinkedSegment(system.index, _label(system.measures[0]),
                                                 _label(system.measures[-1]), source, desk, desks))
            hidden = [p for p in single if not visible[p.get("id")][system.index]]
            for number in system.measures:
                origin = by_id[source] if source else (hidden or single)[0]
                original = keyed[origin.get("id")].get(number)
                if original is None:
                    origin = next(p for p in single if number in keyed[p.get("id")])
                    original = keyed[origin.get("id")][number]
                    source_measure = None
                else:
                    source_measure = original if source else None
                if source_measure is None:
                    measure = _rest_measure(original, measure_length(original))
                elif desks > 1:
                    try:
                        measure = split_measure(_without_trailing_moves(original), desks)[desk]
                    except ValueError as error:
                        notes.append(f"{name}: measure {number} kept unsplit ({error})")
                        measure = deepcopy(original) if desk == 0 else _rest_measure(original, measure_length(original))
                else:
                    measure = deepcopy(original)
                inherited = states[origin.get("id")].get(number, {})
                for tag in _STATE_TAGS if source_measure is not None else _STATE_TAGS[:3]:
                    if tag in inherited and not _same(state.get(tag), inherited[tag]):
                        own = measure.find(f"attributes/{tag}")
                        if own is None:
                            put_attribute(measure, inherited[tag])
                for attributes in measure.findall("attributes"):
                    for tag in _STATE_TAGS:
                        element = attributes.find(tag)
                        if element is not None:
                            state[tag] = element
                _strip_print_object(measure)
                measures.append(measure)
        _clef_from_start(measures)
        main = max(sources, key=lambda s: sum(seg.source_part == s for seg in segments_report)) if sources else None
        report = LinkedPart("", name, tuple(sources), tuple(segments_report))
        rebuilt.append((measures, report, main))

    # Multi-staff parts keep their place relative to the single staves.
    order: list[tuple[float, int, object]] = []
    first_full = staves[full[0]] if full else []
    position = {seg.part_id: i for i, seg in enumerate(first_full)}
    part_index = {p.get("id"): i for i, p in enumerate(parts)}
    for i, item in enumerate(rebuilt):
        order.append((float(i), 0, item))
    for part in multi:
        before = [position[p.get("id")] for p in parts[:part_index[part.get("id")]] if p.get("id") in position]
        order.append((max(before) + 0.5 if before else -0.5, 1, part))
    order.sort(key=lambda row: (row[0], row[1]))

    part_list = root.find("part-list")
    rows = {sp.get("id"): sp for sp in part_list.findall("score-part")}
    for old in part_list.findall("score-part") + part_list.findall("part-group"):
        part_list.remove(old)
    for old in parts:
        root.remove(old)
    reports: list[LinkedPart] = []
    for number, (_, kind, item) in enumerate(order, 1):
        new_id = f"P{number}"
        if kind == 1:
            part = item
            old_id = part.get("id")
            row = deepcopy(rows[old_id])
            reports.append(LinkedPart(new_id, (row.findtext("part-name") or "").strip() or f"Part {number}",
                                      (old_id,), (), kept_whole=True))
        else:
            measures, report, old_id = item
            part = ET.Element("part")
            part.extend(measures)
            row = deepcopy(rows[old_id]) if old_id else ET.Element("score-part")
            for tag in ("part-name", "part-abbreviation"):
                element = row.find(tag)
                if element is None:
                    element = ET.SubElement(row, tag)
                element.text = report.name
            reports.append(LinkedPart(new_id, report.name, report.source_parts, report.segments))
        _rename(row, old_id or "", new_id)
        part.set("id", new_id)
        part_list.append(row)
        root.append(part)
    return root, LinkReport(tuple(reports), tuple(notes), tuple(uncertain))


def _clef_from_start(measures: list[ET.Element]) -> None:
    """Give a part that opens with rests its first clef in measure one."""
    if not measures or measures[0].find("attributes/clef") is not None:
        return
    first = next((clef for measure in measures for clef in measure.iter("clef")), None)
    if first is not None:
        put_attribute(measures[0], first)


def _without_trailing_moves(measure: ET.Element) -> ET.Element:
    """A copy without `<backup>`/`<forward>` after the last note (Audiveris leaves some)."""
    measure = deepcopy(measure)
    timed = [child for child in measure if child.tag in ("note", "backup", "forward")]
    while timed and timed[-1].tag != "note":
        measure.remove(timed.pop())
    return measure


def _label(key: str) -> str:
    return key.split("#")[0]


def _rename(row: ET.Element, old: str, new: str) -> None:
    row.set("id", new)
    for element in row.iter():
        ident = element.get("id")
        if element is not row and ident and old and ident.startswith(old + "-"):
            element.set("id", new + ident[len(old):])
