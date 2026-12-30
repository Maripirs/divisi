"""Lyric strips sit under each vocal staff, bounded by the next staff."""

import pytest

from app.scoreimport.vision_ocr import SWIFT_SOURCE, StripClip, line_text, lyric_strip_clips


def test_lyric_strip_clips_skip_accompaniment_staves():
    staves = [[100, 120], [150, 170], [200, 220], [250, 270], [300, 320], [335, 355]]
    clips = lyric_strip_clips({"2": staves}, staves_per_system=6)
    assert [c.voice for c in clips] == ["soprano", "alto", "tenor", "bass"]
    assert clips[0] == StripClip(2, 1, "soprano", 120.5, 143)
    assert clips[3].bottom == 293


def test_lyric_strip_clips_refuse_narrow_or_partial_pages():
    with pytest.raises(ValueError, match="Narrow"):
        lyric_strip_clips({"1": [[100, 120], [125, 145]]}, staves_per_system=2, voices=("soprano",))
    with pytest.raises(ValueError, match="staves per system"):
        lyric_strip_clips({"1": [[100, 120]]}, staves_per_system=2, voices=("soprano",))


def test_line_text_orders_left_to_right_and_helper_ships():
    assert line_text([{"text": "world", "x": 0.5}, {"text": "hello", "x": 0.1}]) == "hello world"
    assert SWIFT_SOURCE.exists()
