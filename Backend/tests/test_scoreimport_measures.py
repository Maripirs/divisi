"""Printed labels, system maps and merging OMR measures into a score."""

from xml.etree import ElementTree as ET

import pytest

from app.scoreimport.measures import (
    check_contiguous, merge_measures, printed_labels, relabel_measures, shift_measure_numbers, system_measure_map,
)
from app.scoreimport.musicxml import parts_by_id
from tests.scoreimport_helpers import measure, pitched, rest, root, score


def test_printed_labels_and_relabel_keep_everything_else():
    source = score({"P1": [measure(n, rest(16)) for n in (1, 2, 3)],
                    "P2": [measure(n, pitched("C", 4, 16)) for n in (1, 2, 3)]}).encode()
    mapping = printed_labels(3, {1: "0"})
    assert mapping == {1: ("0", True), 2: ("1", False), 3: ("2", False)}
    candidate = relabel_measures(source, mapping)
    labels = [(m.get("number"), m.get("implicit")) for m in ET.fromstring(candidate).find("part")]
    assert labels == [("0", "yes"), ("1", None), ("2", None)]
    assert candidate.replace(b' implicit="yes"', b"").count(b"<note>") == source.count(b"<note>")


def test_relabel_refuses_unexpected_numbering():
    source = score({"P1": [measure(n, rest(16)) for n in (1, 3)]}).encode()
    with pytest.raises(ValueError):
        relabel_measures(source, printed_labels(2, {}))


def test_shift_measure_numbers():
    part = root({"P1": [measure(n, rest(16)) for n in (1, 2)]}).find("part")
    shift_measure_numbers(part, 6)
    assert [m.get("number") for m in part] == ["7", "8"]


def test_system_measure_map():
    rows = system_measure_map({11: [2, 3], 12: [1]}, first_measure=133)
    assert [(r["page"], r["system"], r["measure_start"], r["measure_end"]) for r in rows] == [
        (11, 1, 133, 134), (11, 2, 135, 137), (12, 1, 138, 138)]
    assert rows[-1]["printed_measure_end"] == 6
    check_contiguous(rows)
    with pytest.raises(ValueError):
        check_contiguous([rows[0], rows[2]])


def test_merge_measures_replaces_appends_and_rescales():
    base = root({"P1": [measure(1, pitched("C", 4, 16)), measure(2, rest(16))]}, divisions=4)
    omr = root({"P1": [measure(1, rest(32)), measure(2, pitched("D", 4, 16) + pitched("E", 4, 16)),
                       measure(3, pitched("F", 4, 32))]}, divisions=8)
    target, source = parts_by_id(base)["P1"], parts_by_id(omr)["P1"]
    assert merge_measures(target, source, 2, 3) == [2, 3]
    measures = target.findall("measure")
    assert [m.get("number") for m in measures] == ["1", "2", "3"]
    assert measures[0].findtext("note/pitch/step") == "C"
    assert [n.findtext("duration") for n in measures[1].findall("note")] == ["8", "8"]
    assert measures[2].find("attributes") is None
    with pytest.raises(ValueError):
        merge_measures(target, source, 4, 4)
    merge_measures(target, source, 1, 1)
    first = target.find("measure")
    assert first.findtext("attributes/divisions") == "4" and first.findtext("note/duration") == "16"
