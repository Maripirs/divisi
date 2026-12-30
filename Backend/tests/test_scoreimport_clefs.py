"""Clef snap for choir parts (made-up Audiveris-shaped scores)."""

from xml.etree import ElementTree as ET

from app.scoreimport.clefs import snap_clefs, voice_of
from app.scoreimport.linking import clef_name
from app.scoreimport.musicxml import midi, serialize
from tests.scoreimport_audiveris import audiveris_score, clef_xml, line


def _clefs(part: ET.Element) -> list[tuple[str, str]]:
    return [(m.get("number"), clef_name(c)) for m in part.findall("measure") for c in m.iter("clef")]


def _pitches(part: ET.Element) -> list[list[int]]:
    return [[midi(n) for n in m.findall("note") if n.find("pitch") is not None] for m in part.findall("measure")]


def test_voice_of_part_names():
    assert [voice_of(n) for n in ("Soprano", "Alto 2", "Tenor", "Bass", "Violin", "Piano", "SA")] == [
        "Soprano", "Alto", "Tenor", "Bass", None, None, None]


def test_tenor_read_as_plain_treble_moves_down_an_octave():
    # Systems 2 and 3 lost the 8 under the clef, so their notes came out an octave high.
    score = audiveris_score({"P1": "Tenor"}, {"P1": "G2-1"}, [
        {"P1": [line("C4 D4 E4 F4"), line("G3 A3 B3 C4")]},
        {"P1": ("G2", [line("C5 D5 E5 F5")])},
        {"P1": [line("G4 A4 B4 C5")]},
        {"P1": ("G2-1", [line("E4 D4 C4 B3")])},
    ])
    before = serialize(score)
    snapped, report = snap_clefs(score)
    assert serialize(score) == before
    part = snapped.find("part")
    assert _clefs(part) == [("1", "G2-1")]
    assert _pitches(part) == [[60, 62, 64, 65], [55, 57, 59, 60], [60, 62, 64, 65], [55, 57, 59, 60],
                              [64, 62, 60, 59]]
    assert [(c.first_measure, c.last_measure, c.old, c.new, c.semitones) for c in report.changes] == [
        ("3", "3", "G2", "G2-1", -12), ("4", "4", "G2", "G2-1", -12)]


def test_tenor_from_a_bass_clef_staff_keeps_its_pitches():
    score = audiveris_score({"P1": "Tenor"}, {"P1": "F4"}, [
        {"P1": [line("C4 D4 E4 F4")]},
        {"P1": ("G2-1", [line("G3 A3 B3 C4")])},
    ])
    snapped, report = snap_clefs(score)
    part = snapped.find("part")
    assert _clefs(part) == [("1", "G2-1")]
    assert _pitches(part) == [[60, 62, 64, 65], [55, 57, 59, 60]]
    assert [(c.old, c.semitones) for c in report.changes] == [("F4", 0)]


def test_tenor_with_no_correct_system_uses_a_typical_range():
    score = audiveris_score({"P1": "Tenor"}, {"P1": "G2"}, [{"P1": [line("C5 D5 E5 F5")]}])
    snapped, report = snap_clefs(score)
    assert _pitches(snapped.find("part")) == [[60, 62, 64, 65]]
    assert report.changes[0].semitones == -12


def test_octave_kept_when_the_notes_already_fit_the_voice():
    # A plain treble read whose notes already sit in the tenor range only changes the clef.
    score = audiveris_score({"P1": "Tenor"}, {"P1": "G2-1"}, [
        {"P1": [line("C4 D4 E4 F4")]},
        {"P1": ("G2", [line("A3 B3 C4 D4")])},
    ])
    snapped, report = snap_clefs(score)
    assert _pitches(snapped.find("part"))[1] == [57, 59, 60, 62]
    assert report.changes[0].semitones == 0


def test_clef_change_inside_a_system_is_kept():
    score = audiveris_score({"P1": "Bass"}, {"P1": "F4"}, [
        {"P1": [line("C3 D3 E3 F3"), line("C4 D4 E4 F4")]},
        {"P1": [line("C3 D3 E3 F3")]},
    ])
    second = score.find("part").findall("measure")[1]
    second.insert(0, ET.fromstring(f"<attributes>{clef_xml('G2-1')}</attributes>"))
    snapped, report = snap_clefs(score)
    part = snapped.find("part")
    assert _clefs(part) == [("1", "F4"), ("2", "G2-1"), ("3", "F4")]
    assert report.kept == ("Bass measures 1-2",)
    # The next system starts back in the voice's clef.
    assert [(c.first_measure, c.old, c.new, c.semitones) for c in report.changes] == [("3", "G2-1", "F4", 0)]


def test_instruments_and_correct_parts_are_left_alone():
    score = audiveris_score(
        {"P1": "Soprano", "P2": "Bass", "P3": "Violin", "P4": "Piano"},
        {"P1": "G2", "P2": "F4", "P3": "G2-1", "P4": "piano"},
        [{"P1": [line("C5 D5 E5 F5")], "P2": [line("C3 D3 E3 F3")], "P3": [line("C5 D5 E5 F5", None)]}],
    )
    snapped, report = snap_clefs(score)
    assert report.changes == ()
    assert serialize(snapped) == serialize(score)
