"""Linking one voice's staves across systems (made-up Audiveris-shaped scores)."""

from xml.etree import ElementTree as ET

import pytest

from app.scoreimport.linking import find_systems, label_names, link_parts
from app.scoreimport.musicxml import keyed_measures, midi, serialize
from tests.scoreimport_audiveris import audiveris_score, chords, line


@pytest.mark.parametrize("label, expected", [
    ("SOPRANO", ("Soprano",)), ("S.", ("Soprano",)), ("A1", ("Alto",)), ("T.", ("Tenor",)),
    ("Bass", ("Bass",)), ("Vln.", ("Violin",)), ("Vin.", ("Violin",)), ("Pno.", ("Piano",)),
    ("SA", ("Soprano", "Alto")), ("Tenor/Bass", ("Tenor", "Bass")), ("31", ()), ("2", ()),
    ("V111.", ()), ("", ()),
])
def test_label_names(label, expected):
    assert label_names(label) == expected


def _names(root: ET.Element) -> list[str]:
    return [sp.findtext("part-name") for sp in root.iter("score-part")]


def _pitches(root: ET.Element, index: int) -> list[list[int]]:
    part = root.findall("part")[index]
    return [[midi(n) for n in m.findall("note") if n.find("pitch") is not None] for m in part.findall("measure")]


S1, S2 = line("C5 D5 E5 F5"), line("G5 F5 E5 D5")
A1, A2 = line("F4 G4 A4 G4"), line("E4 F4 G4 A4")
T1, T2 = line("C4 D4 E4 F4"), line("G3 A3 B3 C4")
B1, B2 = line("C3 D3 E3 F3"), line("G2 A2 B2 C3")


def _satb_label_change() -> ET.Element:
    """Full names on the first system, abbreviations on the second, full again on the third."""
    labels = {"P1": "S.", "P2": "A.", "P3": "T.", "P4": "B.",
              "P5": "SOPRANO", "P6": "ALTO", "P7": "TENOR", "P8": "BASS", "P9": "Piano"}
    clefs = {"P1": "G2", "P2": "G2", "P3": "G2-1", "P4": "F4", "P5": "G2", "P6": "G2",
             "P7": "G2-1", "P8": "F4", "P9": "piano"}
    return audiveris_score(labels, clefs, [
        {"P5": [S1], "P6": [A1], "P7": [T1], "P8": [B1]},
        {"P1": [S2], "P2": [A2], "P3": [T2], "P4": [B2]},
        {"P5": [S1], "P6": [A1], "P7": [T1], "P8": [B1]},
    ])


def test_find_systems_from_print_marks():
    systems = find_systems(_satb_label_change())
    assert [s.measures for s in systems] == [("1",), ("2",), ("3",)]


def test_label_change_merges_into_one_part_per_voice_and_keeps_piano():
    source = _satb_label_change()
    before = serialize(source)
    linked, report = link_parts(source)
    assert serialize(source) == before
    assert _names(linked) == ["Soprano", "Alto", "Tenor", "Bass", "Piano"]
    assert _pitches(linked, 0) == [[72, 74, 76, 77], [79, 77, 76, 74], [72, 74, 76, 77]]
    assert _pitches(linked, 3) == [[48, 50, 52, 53], [43, 45, 47, 48], [48, 50, 52, 53]]
    assert report.parts[0].source_parts == ("P5", "P1")
    assert report.parts[4].kept_whole and report.parts[4].source_parts == ("P9",)
    assert report.changed
    assert len(linked.findall("part")[4].findall("measure")) == 3
    assert linked.find(".//staff-details") is None


def test_part_list_rows_and_ids_are_renamed():
    linked, _ = link_parts(_satb_label_change())
    rows = linked.findall("part-list/score-part")
    assert [row.get("id") for row in rows] == ["P1", "P2", "P3", "P4", "P5"]
    assert [p.get("id") for p in linked.findall("part")] == ["P1", "P2", "P3", "P4", "P5"]
    assert rows[0].find("score-instrument").get("id") == "P1-I1"
    assert rows[0].findtext("part-abbreviation") == "Soprano"


def test_dropped_staves_for_resting_voices_keep_their_lanes():
    labels = {"P1": "SOPRANO", "P2": "ALTO", "P3": "TENOR", "P4": "BASS"}
    clefs = {"P1": "G2", "P2": "G2", "P3": "G2-1", "P4": "F4"}
    linked, report = link_parts(audiveris_score(labels, clefs, [
        {"P1": [S1], "P2": [A1], "P3": [T1], "P4": [B1]},
        {"P3": [T2], "P4": [B2]},
        {"P1": [S2], "P2": [A2], "P3": [T1], "P4": [B1]},
    ]))
    assert _names(linked) == ["Soprano", "Alto", "Tenor", "Bass"]
    assert _pitches(linked, 0)[1] == [] and _pitches(linked, 1)[1] == []
    assert _pitches(linked, 2)[1] == [55, 57, 59, 60]
    assert _pitches(linked, 3)[1] == [43, 45, 47, 48]
    rest = linked.findall("part")[0].findall("measure")[1].find("note/rest")
    assert rest.get("measure") == "yes"
    assert report.parts[0].segments[1].source_part is None


def test_mangled_labels_and_shuffled_parts_link_by_staff_position():
    # Audiveris gave every system new parts; labels are OCR noise except A1 and the violin's.
    # Part order follows the page top to bottom, as Audiveris builds it.
    labels = {"P1": "2", "P2": "A1", "P3": "Vln.", "P4": "31", "P5": "2", "P6": "Voice", "P7": "Vin."}
    clefs = {pid: "G2" for pid in labels}
    violin1, violin2 = line("A5 B5 C6 D6", None), line("E5 D5 C5 B4", None)
    linked, report = link_parts(audiveris_score(labels, clefs, [
        {"P1": [S1], "P2": [A1], "P3": [violin1]},
        {"P4": [S2], "P5": [A2], "P7": [violin2]},
        {"P6": [S2], "P7": [violin1]},
    ]))
    assert _names(linked) == ["Soprano", "Alto", "Violin"]
    assert _pitches(linked, 0) == [[72, 74, 76, 77], [79, 77, 76, 74], [79, 77, 76, 74]]
    assert _pitches(linked, 1)[2] == []
    assert _pitches(linked, 2)[2] == [81, 83, 84, 86]
    assert report.parts[2].source_parts == ("P3", "P7")


def test_condensed_staves_split_onto_their_voices():
    labels = {"P1": "S", "P2": "A", "P3": "T", "P4": "B", "P5": "SA", "P6": "TB"}
    clefs = {"P1": "G2", "P2": "G2", "P3": "G2-1", "P4": "F4", "P5": "G2", "P6": "F4"}
    linked, report = link_parts(audiveris_score(labels, clefs, [
        {"P5": [chords("C5/F4 D5/G4 E5/A4 F5/G4")], "P6": [chords("C4/C3 D4/D3 E4/E3 F4/F3")]},
        {"P1": [S2], "P2": [A2], "P3": [T2], "P4": [B2]},
    ]))
    assert _names(linked) == ["Soprano", "Alto", "Tenor", "Bass"]
    assert [_pitches(linked, i)[0] for i in range(4)] == [
        [72, 74, 76, 77], [65, 67, 69, 67], [60, 62, 64, 65], [48, 50, 52, 53]]
    assert [_pitches(linked, i)[1] for i in range(4)] == [
        [79, 77, 76, 74], [64, 65, 67, 69], [55, 57, 59, 60], [43, 45, 47, 48]]
    first = report.parts[1].segments[0]
    assert (first.source_part, first.desk, first.desks) == ("P5", 1, 2)


def test_part_opening_with_rests_gets_its_clef_in_measure_one():
    labels = {"P1": "SOPRANO", "P2": "ALTO", "P3": "TENOR", "P4": "BASS", "P5": "T.", "P6": "B."}
    clefs = {"P1": "G2", "P2": "G2", "P3": "G2-1", "P4": "F4", "P5": "G2-1", "P6": "F4"}
    linked, _ = link_parts(audiveris_score(labels, clefs, [
        {"P5": [T1], "P6": [B1]},
        {"P1": [S1], "P2": [A1], "P3": [T2], "P4": [B2]},
    ]))
    assert _names(linked) == ["Soprano", "Alto", "Tenor", "Bass"]
    soprano = linked.findall("part")[0]
    first = soprano.find("measure")
    assert first.findtext("attributes/clef/sign") == "G"
    assert first.findtext("attributes/divisions") == "4"
    tenor = linked.findall("part")[2]
    assert tenor.find("measure").findtext("attributes/clef/clef-octave-change") == "-1"


def test_repeated_measure_numbers_stay_apart():
    labels = {"P1": "S", "P2": "A"}
    clefs = {"P1": "G2", "P2": "G2"}
    source = audiveris_score(labels, clefs, [{"P1": [S1, S2], "P2": [A1, A2]}])
    for part in source.findall("part"):
        part.findall("measure")[1].set("number", "1")
    linked, _ = link_parts(source)
    assert list(keyed_measures(linked.find("part"))) == ["1", "1#2"]
    assert _pitches(linked, 0) == [[72, 74, 76, 77], [79, 77, 76, 74]]
