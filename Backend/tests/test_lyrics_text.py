"""Typed lyric lines become (text, syllabic) slots; syllabic runs must close."""

import pytest

from app.lyrics.text import check_syllabic_sequence, parse_syllables


def test_parse_syllables_splits_words_and_skips():
    assert parse_syllables("lay the lil|y _ o") == [
        ("lay", "single"), ("the", "single"), ("lil", "begin"), ("y", "end"), (None, None), ("o", "single"),
    ]


def test_parse_syllables_continues_words_across_lines():
    assert parse_syllables("en ca|") == [("en", "single"), ("ca", "begin")]
    assert parse_syllables("|den|ce sur") == [("den", "middle"), ("ce", "end"), ("sur", "single")]
    assert parse_syllables("|pro|") == [("pro", "middle")]


def test_parse_syllables_other_separator():
    assert parse_syllables("Jack-a-roe", separator="-") == [("Jack", "begin"), ("a", "middle"), ("roe", "end")]


def test_parse_syllables_rejects_empty_syllable():
    with pytest.raises(ValueError):
        parse_syllables("moun||tain")
    with pytest.raises(ValueError):
        parse_syllables("|")


def test_check_syllabic_sequence():
    check_syllabic_sequence(["single", "begin", "middle", "end", "single"])
    for bad in (["begin", "single"], ["end"], ["begin"], ["middle", "end"], ["sung"]):
        with pytest.raises(ValueError):
            check_syllabic_sequence(bad)
