"""Divisi desks, written voices and condensed staff expansion."""

from xml.etree import ElementTree as ET

import pytest

from app.scoreimport.musicxml import midi, serialize
from app.scoreimport.parts import (
    PartEntry, desk_pitch_index, expand_condensed_part, extract_voice, set_part_list, split_chords, split_measure,
)
from tests.scoreimport_helpers import backup, measure, pitched, rest, root


@pytest.mark.parametrize("size, expected", [
    (1, [0, 0, 0, 0]), (2, [0, 0, 1, 1]), (3, [0, 1, 2, 2]), (4, [0, 1, 2, 3]),
])
def test_desk_pitch_index_four_desks(size, expected):
    assert [desk_pitch_index(desk, 4, size) for desk in range(4)] == expected


def test_desk_pitch_index_more_pitches_than_desks():
    assert [desk_pitch_index(desk, 2, 3) for desk in range(2)] == [0, 2]
    with pytest.raises(ValueError):
        desk_pitch_index(2, 2, 2)


def _chordal() -> ET.Element:
    body = (pitched("C", 4) + pitched("E", 4, chord=True) + pitched("G", 4, chord=True)
            + rest() + pitched("D", 4, 8, kind="half"))
    m = ET.fromstring(measure(1, body))
    lyric = ET.SubElement(m.findall("note")[1], "lyric")
    ET.SubElement(lyric, "text").text = "Ah"
    return m


def test_split_chords_keeps_one_note_per_chord_and_moves_lyric():
    top = split_chords(_chordal(), 0, 2)
    bottom = split_chords(_chordal(), 1, 2)
    assert [midi(n) if n.find("pitch") is not None else None for n in top.findall("note")] == [67, None, 62]
    assert [midi(n) if n.find("pitch") is not None else None for n in bottom.findall("note")] == [60, None, 62]
    assert top.find("note/chord") is None
    assert top.findtext("note/lyric/text") == bottom.findtext("note/lyric/text") == "Ah"


def test_extract_voice_inserts_forward_for_gaps():
    source = ET.fromstring(measure(1, pitched("E", 5, 16, kind="whole") + backup(16) + rest(8, voice="2")
                                   + pitched("G", 4, 8, voice="2", kind="half")))
    lower = extract_voice(source, "2")
    assert [child.tag for child in lower] == ["note", "note"]
    assert lower.findall("note")[1].findtext("voice") == "1"
    only_note = ET.fromstring(measure(1, pitched("E", 5, 16, kind="whole") + backup(8)
                                      + pitched("G", 4, 8, voice="2", kind="half")))
    assert [child.tag for child in extract_voice(only_note, "2")] == ["forward", "note"]


def test_split_measure_uses_voices_when_they_match_desks():
    source = ET.fromstring(measure(1, pitched("E", 5, 16, kind="whole") + backup(16)
                                   + pitched("G", 4, 16, voice="2", kind="whole")))
    upper, lower = split_measure(source, 2)
    assert upper.findtext("note/pitch/step") == "E" and lower.findtext("note/pitch/step") == "G"
    with pytest.raises(ValueError):
        split_measure(source, 3)


def test_expand_condensed_part_and_part_list():
    score = root({"P1": [measure(1, pitched("C", 4) + pitched("A", 4, chord=True) + rest(12)),
                         measure(2, pitched("F", 4, 16, kind="whole"))]})
    soprano, alto = expand_condensed_part(score.find("part"), 2, ["S", "A"])
    assert [m.findtext("note/pitch/step") for m in soprano] == ["A", "F"]
    assert [m.findtext("note/pitch/step") for m in alto] == ["C", "F"]
    set_part_list(score, [PartEntry("S", "Soprano", "S"), PartEntry("A", "Alto")], {"S": soprano, "A": alto})
    reread = ET.fromstring(serialize(score))
    assert [p.get("id") for p in reread.findall("part")] == ["S", "A"]
    assert [n.text for n in reread.iter("part-name")] == ["Soprano", "Alto"]
