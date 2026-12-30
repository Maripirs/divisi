"""Lyric lanes onto attacks, music21 onsets onto raw notes, text corrections."""

from xml.etree import ElementTree as ET

import pytest
from music21 import converter

from app.lyrics.aligned import select_lyric_onsets
from app.scoreimport.lyrics import LyricLane, apply_lyric_lanes, correct_lyrics, xml_notes_for_onsets
from app.scoreimport.musicxml import serialize
from tests.scoreimport_helpers import measure, pitched, rest, root, score


def _two_bars():
    return root({"P1": [measure(1, pitched("C", 4) + pitched("D", 4) + pitched("E", 4, 8, tie="start", kind="half")),
                        measure(2, pitched("E", 4, 4, tie="stop") + pitched("F", 4) + rest(8))]})


def test_apply_lyric_lanes_writes_syllables_in_order():
    tree = _two_bars()
    report = apply_lyric_lanes(tree, [LyricLane("P1", 1, 2, "lil|y _ o")], skip_tie_continuations=True)
    assert report == [{"part_id": "P1", "measures": [1, 2], "attacks": 4, "lyrics": 3}]
    lyrics = [(n.findtext("lyric/text"), n.findtext("lyric/syllabic")) for n in tree.iter("note")]
    assert lyrics == [("lil", "begin"), ("y", "end"), (None, None), (None, None), ("o", "single"), (None, None)]


def test_apply_lyric_lanes_omit_and_override():
    bad = LyricLane("P1", 1, 2, "a b c d", omit=frozenset({(1, 1)}), syllabic_overrides={3: "sung"})
    with pytest.raises(ValueError, match="override"):
        apply_lyric_lanes(_two_bars(), [bad])
    tree = _two_bars()
    lane = LyricLane("P1", 1, 2, "a b c d", omit=frozenset({(1, 1)}), syllabic_overrides={3: "end"})
    apply_lyric_lanes(tree, [lane])
    lyrics = [(n.findtext("lyric/text"), n.findtext("lyric/syllabic")) for n in tree.iter("note")]
    assert lyrics[:2] == [("a", "single"), (None, None)]
    assert lyrics[4] == ("d", "end")
    with pytest.raises(ValueError, match="omitted"):
        apply_lyric_lanes(_two_bars(), [LyricLane("P1", 1, 1, "a b", omit=frozenset({(1, 7)}))])


def test_apply_lyric_lanes_count_mismatch_writes_nothing():
    tree = _two_bars()
    with pytest.raises(ValueError, match="syllable slots"):
        apply_lyric_lanes(tree, [LyricLane("P1", 1, 1, "one"), LyricLane("P1", 2, 2, "too many words here")])
    assert tree.find(".//lyric") is None


def test_apply_lyric_lanes_refuses_double_claims():
    tree = _two_bars()
    with pytest.raises(ValueError, match="claimed"):
        apply_lyric_lanes(tree, [LyricLane("P1", 1, 1, "a b c"), LyricLane("P1", 1, 1, "d e f")])


def test_xml_notes_for_onsets_matches_music21_selection(tmp_path):
    tree = _two_bars()
    path = tmp_path / "score.musicxml"
    path.write_bytes(serialize(tree))
    parsed = converter.parse(str(path)).parts[0]
    onsets = select_lyric_onsets(parsed, 1, 2)
    raw = ET.fromstring(path.read_bytes()).find("part")
    found = xml_notes_for_onsets(raw, parsed, onsets, 4)
    assert [(number, tick, note.findtext("pitch/step")) for number, tick, note in found] == [
        (1, 0, "C"), (1, 4, "D"), (1, 8, "E"), (2, 4, "F")]


def test_correct_lyrics_replaces_only_addressed_text():
    body = pitched("C", 4).replace("</note>", "<lyric><text>teh</text></lyric></note>") + rest(12)
    source = score({"P1": [measure(1, body)]}).encode()
    fixed = correct_lyrics(source, [{"part_id": "P1", "measure": 1, "lyric_index": 0, "old": "teh", "new": "the"}])
    assert fixed == source.replace(b"teh", b"the")
    with pytest.raises(ValueError):
        correct_lyrics(source, [{"part_id": "P1", "measure": 1, "lyric_index": 0, "old": "the", "new": "a"}])
