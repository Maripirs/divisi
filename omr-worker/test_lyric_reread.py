"""Tests for the LSTM lyric re-read's pure part, on tiny made-up sheets."""

from __future__ import annotations

import pytest

import lyric_reread as lr
from lyric_reread import Item, Line, Word


def sheet_xml(items: list[tuple[str, str, str, int, int]], line_id: str = "10") -> str:
    """A minimal Audiveris sheet XML: one lyric line holding `items`
    (id, kind, value, x, w), plus a chord relation that must be ignored."""
    inters = "".join(
        f'<lyric-item kind="{kind}" value="{value}" font="BS-30" grade="0.8" staff="1" id="{i}">'
        f'<bounds x="{x}" y="500" w="{w}" h="28"/><location x="{x}" y="528"/></lyric-item>'
        for i, kind, value, x, w in items
    )
    rels = "".join(f'<relation source="{line_id}" target="{i}"><containment/></relation>' for i, *_ in items)
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sheet><page><system><sig><inters>'
        f'<lyric-line number="1" role="Lyrics" staff="1" id="{line_id}"><bounds x="100" y="495" w="400" h="35"/></lyric-line>'
        f"{inters}</inters><relations>{rels}"
        '<relation source="7" target="8"><chord-syllable/></relation>'
        "</relations></sig></system></page></sheet>"
    )


def line_of(*items: tuple[str, str, int, int]) -> Line:
    """A Line of (kind, value, x, w) items, ids 1, 2, ..."""
    return Line(
        "10", 100, 495, 400, 35, tuple(Item(str(k), kind, value, x, w) for k, (kind, value, x, w) in enumerate(items, 1))
    )


def test_lyric_lines_reads_items_in_x_order():
    xml = sheet_xml([("2", "Syllable", "ing", 300, 40), ("1", "Syllable", "leav", 200, 60)])
    (line,) = lr.lyric_lines(xml)
    assert (line.id, line.x, line.y, line.w, line.h) == ("10", 100, 495, 400, 35)
    assert [(i.id, i.value, i.x, i.w) for i in line.items] == [("1", "leav", 200, 60), ("2", "ing", 300, 40)]


def test_parse_tsv_groups_words_by_page():
    tsv = (
        "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
        "1\t1\t0\t0\t0\t0\t0\t0\t500\t60\t-1\t\n"
        "5\t1\t1\t1\t1\t1\t20\t5\t40\t30\t95.5\tJack,\n"
        "5\t1\t1\t1\t1\t2\t70\t5\t30\t30\t91\t \n"
        "5\t2\t1\t1\t1\t1\t10\t5\t50\t30\t88\tOoo\n"
    )
    assert lr.parse_tsv(tsv) == {1: [Word("Jack,", 95.5, 20, 40)], 2: [Word("Ooo", 88.0, 10, 50)]}


@pytest.mark.parametrize(
    "text, expected",
    [
        ("leav-ing", ["leav", "ing"]),
        ("a-sail-ing", ["a", "sail", "ing"]),
        ("coun-", ["coun"]),
        ("Ooo–", ["Ooo"]),
        ("o__", ["o"]),
        ("――", []),
        ("Jack,", ["Jack,"]),
    ],
)
def test_syllables(text, expected):
    assert lr.syllables(text) == expected


@pytest.mark.parametrize(
    "old, new, conf, taken",
    [
        ("lack", "Jack", 95, True),  # a letter misread, same length
        ("eav", "leav", 92, True),  # a lost letter comes back
        ("000", "Ooo", 70, True),  # digits for letters
        ("V1", "vi", 65, True),
        ("GX", "ex", 90, True),  # no vowel: a misread
        ("lack", "Jack", 70, False),  # letters already: needs 80
        ("000", "Ooo", 50, False),
        ("sur", "su", 95, False),  # LSTM dropped a letter
        ("cry", "cy", 95, False),
        ("re", "Te", 95, False),  # too different
        ("o", "O", 99, False),  # case only
        ("dwell.", "dwell", 95, False),  # punctuation only
        ("000", "47", 99, False),  # LSTM digits never replace anything
        ("p", "\u2014", 99, False),
    ],
)
def test_better_reading(old, new, conf, taken):
    assert lr.better_reading(old, new, conf) is taken


def test_hyphenated_word_maps_onto_its_syllables_in_order():
    line = line_of(("Syllable", "a", 200, 20), ("Syllable", "sall", 240, 60), ("Syllable", "lng", 330, 50))
    words = [Word("a-sail-ing", 90, 195, 190)]
    assert lr.align_line(line, words) == [lr.Edit("2", "sall", "sail"), lr.Edit("3", "lng", "ing")]


def test_number_item_becomes_a_syllable_and_stray_number_is_left_alone():
    # Legacy read "A 1eav ing" with the "1" as its own Number item.
    line = line_of(
        ("Number", "000", 120, 60),
        ("Syllable", "A", 200, 20),
        ("Number", "1", 250, 8),
        ("Syllable", "eav", 260, 60),
        ("Syllable", "ing", 340, 50),
    )
    words = [Word("Ooo", 75, 118, 64), Word("A", 90, 200, 22), Word("-", 92, 225, 15), Word("leav-ing", 92, 248, 145)]
    assert lr.align_line(line, words) == [lr.Edit("1", "000", "Ooo"), lr.Edit("4", "eav", "leav")]


def test_mismatched_syllable_count_keeps_audiveris():
    line = line_of(("Syllable", "trou", 200, 60), ("Syllable", "hle", 300, 50))
    assert lr.align_line(line, [Word("trou-ble-some", 95, 195, 220)]) == []


def test_two_words_over_one_item_keeps_audiveris():
    line = line_of(("Syllable", "Iack", 200, 120))
    assert lr.align_line(line, [Word("Jack", 95, 200, 50), Word("Jill", 95, 270, 50)]) == []


def test_low_confidence_and_far_away_words_are_ignored():
    line = line_of(("Number", "000", 200, 60), ("Syllable", "lack", 400, 60))
    words = [Word("Ooo", 30, 200, 60), Word("Jack", 99, 600, 60)]
    assert lr.align_line(line, words) == []


def test_apply_edits_changes_only_the_edited_items():
    xml = sheet_xml([("1", "Number", "000", 200, 60), ("2", "Syllable", "lack", 300, 60), ("3", "Syllable", "he", 400, 40)])
    out = lr.apply_edits(xml, [lr.Edit("1", "000", "O&o"), lr.Edit("2", "lack", 'J"ack')])
    assert '<lyric-item kind="Syllable" value="O&amp;o" font="BS-30" grade="0.8" staff="1" id="1">' in out
    assert 'value="J&quot;ack"' in out
    assert out.replace('kind="Syllable" value="O&amp;o"', 'kind="Number" value="000"').replace(
        'value="J&quot;ack"', 'value="lack"'
    ) == xml
    assert [i.value for i in lr.lyric_lines(out)[0].items] == ["O&o", 'J"ack', "he"]
    assert lr.apply_edits(xml, []) is xml


def test_crop_box_pads_and_stays_on_the_page():
    line = Line("1", 10, 5, 400, 30, ())
    assert lr.crop_box(line, 1000, 1000) == (0, 0, 440, 45)
    assert lr.crop_box(line, 420, 40) == (0, 0, 420, 40)
