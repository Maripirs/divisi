"""A reviewed manifest's syllables must land on the generated MusicXML in
the same words and the same order. The exact-count check in
apply_reviewed_lyrics.py cannot see a bug that keeps the right count but
puts syllables on the wrong notes; comparing reconstructed words can.

Runs on a small made-up SATB score and manifest written inline, so it
works on any checkout (the real reviewed manifests are gitignored)."""

import json
import sys
from pathlib import Path

import pytest
from music21 import converter, note, stream

from app.lyrics.aligned import manifest_segment_words, part_lyric_words
from app.lyrics.inject import _match_parts_to_voices
from app.scoreimport.manifest import sha256_hex

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND / "scripts"))
from apply_reviewed_lyrics import run as build_candidate  # noqa: E402

VOICES = ("soprano", "alto", "tenor", "bass")

# Per measure, per voice: (text, syllabic) for each of the four quarter
# notes. Multi-syllable words and different words per voice, so a
# syllable landing on the wrong note or in the wrong part changes words.
_LYRICS = {
    1: {
        "soprano": [("Glo", "begin"), ("ri", "middle"), ("a", "end"), ("in", "single")],
        "alto": [("Sing", "single"), ("we", "single"), ("all", "single"), ("now", "single")],
        "tenor": [("Al", "begin"), ("le", "middle"), ("lu", "middle"), ("ia", "end")],
        "bass": [("Lo", "single"), ("the", "single"), ("morn", "begin"), ("ing", "end")],
    },
    2: {
        "soprano": [("ex", "begin"), ("cel", "middle"), ("sis", "end"), ("De", "begin")],
        "alto": [("of", "single"), ("the", "single"), ("New", "single"), ("year", "single")],
        "tenor": [("A", "begin"), ("men", "end"), ("and", "single"), ("so", "single")],
        "bass": [("breaks", "single"), ("a", "single"), ("gain", "single"), ("now", "single")],
    },
    3: {
        "soprano": [("o", "end"), ("glo", "begin"), ("ri", "middle"), ("a", "end")],
        "alto": [("hap", "begin"), ("py", "end"), ("new", "single"), ("day", "single")],
        "tenor": [("sing", "single"), ("we", "single"), ("joy", "begin"), ("ful", "end")],
        "bass": [("o", "single"), ("ver", "begin"), ("the", "middle"), ("hill", "end")],
    },
}


def _write_score(path: Path) -> Path:
    score = stream.Score()
    for name in VOICES:
        part = stream.Part()
        part.partName = name.title()
        for number in sorted(_LYRICS):
            measure = stream.Measure(number=number)
            for pitch in ("C4", "D4", "E4", "F4"):
                measure.append(note.Note(pitch, quarterLength=1))
            part.append(measure)
        score.insert(0, part)
    score.write("musicxml", fp=str(path))
    return path


def _segment(start: int, end: int) -> dict:
    return {
        "measure_start": start,
        "measure_end": end,
        "voices": [
            {
                "voice": voice,
                "syllables": [
                    {"text": text, "syllabic": syllabic}
                    for number in range(start, end + 1)
                    for text, syllabic in _LYRICS[number][voice]
                ],
            }
            for voice in VOICES
        ],
    }


@pytest.fixture()
def manifest_path(tmp_path) -> Path:
    music = _write_score(tmp_path / "source.musicxml")
    manifest = {
        "piece": "Made-up carol",
        # `run` resolves this against Backend/; an absolute path wins.
        "source_musicxml": str(music),
        "source_musicxml_sha256": sha256_hex(music.read_bytes()),
        "source_pdf_sha256": "0" * 64,
        # One system of two measures, then one of one.
        "segments": [_segment(1, 2), _segment(3, 3)],
    }
    path = tmp_path / "made-up-carol.json"
    path.write_text(json.dumps(manifest))
    return path


def _assert_words_match(manifest: dict, candidate: Path) -> None:
    parts = _match_parts_to_voices(converter.parse(str(candidate)))
    for segment in manifest["segments"]:
        start, end = segment["measure_start"], segment["measure_end"]
        for entry in segment["voices"]:
            part = parts.get(entry["voice"])
            if part is None:
                continue
            assert part_lyric_words(part, start, end) == manifest_segment_words(entry), (
                f"measures {start}-{end} voice {entry['voice']}"
            )


def test_manifest_words_match_generated_musicxml(manifest_path, tmp_path):
    manifest = json.loads(manifest_path.read_text())
    candidate = tmp_path / "candidate.musicxml"
    build_candidate(manifest_path, candidate)

    parts = _match_parts_to_voices(converter.parse(str(candidate)))
    assert set(parts) == set(VOICES)
    # "De-o" spans the system break, so each segment holds its own half.
    assert manifest_segment_words(manifest["segments"][0]["voices"][0]) == [
        "Gloria", "in", "excelsis", "De",
    ]
    _assert_words_match(manifest, candidate)


def test_word_comparison_catches_syllables_in_the_wrong_order(manifest_path, tmp_path):
    """Same syllable count, two syllables swapped: the count check would
    pass, the word comparison must not."""
    manifest = json.loads(manifest_path.read_text())
    candidate = tmp_path / "candidate.musicxml"
    build_candidate(manifest_path, candidate)

    score = converter.parse(str(candidate))
    soprano = _match_parts_to_voices(score)["soprano"]
    first, second = list(soprano.measure(1).notes)[:2]
    first.lyrics, second.lyrics = second.lyrics, first.lyrics
    swapped = tmp_path / "swapped.musicxml"
    score.write("musicxml", fp=str(swapped))

    with pytest.raises(AssertionError, match="measures 1-2 voice soprano"):
        _assert_words_match(manifest, swapped)
