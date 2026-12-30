"""Reviewed lyric manifests: segment checks, score repairs, full candidate build."""

import json

import pytest
from music21 import converter, note, stream, tie

from app.lyrics.reviewed import apply_score_repairs, build_reviewed_candidate, check_segments, preserve_source_parts

VOICES = ("soprano", "alto", "tenor", "bass")


def _satb(path):
    score = stream.Score()
    for name in VOICES:
        part = stream.Part()
        part.partName = name.title()
        for number in (1, 2):
            measure = stream.Measure(number=number)
            measure.append(note.Note("C4", quarterLength=2))
            measure.append(note.Note("D4", quarterLength=2))
            part.append(measure)
        score.insert(0, part)
    score.write("musicxml", fp=str(path))
    return path


def _segment(start, end, words):
    return {"measure_start": start, "measure_end": end, "voices": [
        {"voice": voice, "syllables": [{"text": w, "syllabic": "single"} for w in words]} for voice in VOICES]}


def test_check_segments():
    check_segments([_segment(1, 1, ["a", "b"]), _segment(2, 2, ["c", "d"])])
    with pytest.raises(ValueError, match="unordered"):
        check_segments([_segment(2, 2, []), _segment(1, 1, [])])
    bad = _segment(1, 1, ["a"])
    bad["voices"].pop()
    with pytest.raises(ValueError, match="SATB"):
        check_segments([bad])


def test_score_repairs_split_and_untie(tmp_path):
    score = converter.parse(str(_satb(tmp_path / "s.musicxml")))
    soprano = score.parts[0]
    soprano.measure(2).notes[0].tie = tie.Tie("start")
    apply_score_repairs(score, [
        {"kind": "split_note", "voice": "soprano", "measure": 1, "offset": 0, "expected_duration": "2",
         "pitch": "C4", "durations": ["1", "1"]},
        {"kind": "remove_ties", "voice": "soprano", "measure": 2, "offsets": [4.0]},
    ])
    assert [n.quarterLength for n in soprano.measure(1).notes] == [1, 1, 2]
    assert soprano.measure(2).notes[0].tie is None
    with pytest.raises(ValueError, match="duration changed"):
        apply_score_repairs(score, [{"kind": "replace_rest", "voice": "alto", "measure": 1, "offset": 0,
                                     "expected_duration": "4", "pitch": "C4"}])


def test_build_reviewed_candidate_round_trips(tmp_path):
    music = _satb(tmp_path / "source.musicxml")
    manifest = {"piece": "Made-up song", "segments": [_segment(1, 1, ["Hel", "lo"]), _segment(2, 2, ["good", "bye"])]}
    output = tmp_path / "out" / "candidate.musicxml"
    result = build_reviewed_candidate(manifest, music, output)
    assert result["lyrics_by_voice"] == {voice: 4 for voice in sorted(VOICES)}
    written = converter.parse(str(output))
    assert [l.text for n in written.parts[1].recurse().notes for l in n.lyrics] == ["Hel", "lo", "good", "bye"]
    assert written.metadata.title == "Made-up song"
    json.dumps(result)


def test_build_reviewed_candidate_needs_full_coverage(tmp_path):
    music = _satb(tmp_path / "source.musicxml")
    with pytest.raises(ValueError, match="cover"):
        build_reviewed_candidate({"piece": "x", "segments": [_segment(1, 1, ["a", "b"])]}, music, tmp_path / "c.xml")


def test_preserve_source_parts_swaps_part_text():
    source = '<score-partwise><part id="P1"><measure number="1">old</measure></part></score-partwise>'
    candidate = '<score-partwise><part id="P1"><measure number="1">new</measure></part></score-partwise>'
    assert preserve_source_parts(source, candidate, [0]) == source
