"""Onsets in divisions, top attacks, fingerprints and serialization."""

from xml.etree import ElementTree as ET

from app.scoreimport.musicxml import (
    attack_notes, chord_groups, doctype_of, midi, music_fingerprint, note_events, serialize, set_lyric,
    sung_lyric_count,
)
from tests.scoreimport_helpers import backup, measure, pitched, rest, root


def _two_voice_measure() -> ET.Element:
    body = (pitched("E", 5, 8, kind="half") + pitched("C", 5, 8, tie="start", kind="half")
            + backup(16) + pitched("G", 4) + pitched("A", 4) + pitched("B", 4, 8, kind="half"))
    return root({"P1": [measure(1, body)]}).find("part/measure")


def test_midi_reads_step_alter_octave():
    note = ET.fromstring(pitched("B", 3, alter=-1))
    assert midi(note) == 58


def test_note_events_follow_backup_and_chords():
    m = ET.fromstring(measure(1, pitched("C", 4) + pitched("E", 4, chord=True) + rest() + backup(8) + pitched("G", 3)))
    assert [onset for onset, _ in note_events(m)] == [0, 0, 4, 0]


def test_attack_notes_take_top_pitch_and_optionally_skip_ties():
    m = _two_voice_measure()
    assert [(onset, midi(n)) for onset, n in attack_notes(m)] == [(0, 76), (4, 69), (8, 72)]
    m = ET.fromstring(measure(1, pitched("C", 4, tie="start") + pitched("C", 4, tie="stop") + pitched("D", 4)))
    assert [onset for onset, _ in attack_notes(m)] == [0, 4, 8]
    assert [onset for onset, _ in attack_notes(m, skip_tie_continuations=True)] == [0, 8]


def test_chord_groups():
    m = ET.fromstring(measure(1, pitched("C", 4) + pitched("E", 4, chord=True) + rest()))
    assert [len(group) for group in chord_groups(m)] == [2, 1]


def test_fingerprint_ignores_lyrics_only():
    m = _two_voice_measure()
    before = music_fingerprint(m)
    set_lyric(m.find("note"), "la")
    assert music_fingerprint(m) == before
    assert sung_lyric_count(m) == 1
    m.find("note/pitch/octave").text = "6"
    assert music_fingerprint(m) != before


def test_serialize_round_trips_doctype():
    data = serialize(root({"P1": [measure(1, rest(16))]}))
    assert data.startswith(b'<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE score-partwise')
    assert doctype_of(data).startswith("<!DOCTYPE score-partwise")
    assert ET.fromstring(data).tag == "score-partwise"
    assert doctype_of(serialize(ET.fromstring(data), doctype=None)) is None
