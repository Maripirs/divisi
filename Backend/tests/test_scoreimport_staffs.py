"""Missing staves on a scanned page are filled from a reference layout."""

import pytest

from app.scoreimport.staffs import fill_from_reference, fit_one_missing

REFERENCE = [(100.0, 120.0), (150.0, 170.0), (300.0, 320.0), (350.0, 370.0)]


def test_fill_from_reference_shifts_missing_staff_with_its_system():
    observed = [(103.0, 123.0), (153.0, 173.0), (355.0, 375.0)]
    boxes, missing = fill_from_reference(observed, REFERENCE, 2)
    assert missing == [2]
    assert boxes[2] == [305.0, 325.0]
    assert boxes[0] == [103.0, 123.0]


def test_fill_from_reference_complete_and_too_sparse():
    assert fill_from_reference(REFERENCE, REFERENCE, 2) == ([list(b) for b in REFERENCE], [])
    with pytest.raises(ValueError):
        fill_from_reference([(100.0, 120.0)], REFERENCE, 2, max_missing=2)


def test_fit_one_missing_handles_scale_and_shift():
    observed = [(top * 1.1 + 5, bottom * 1.1 + 5) for top, bottom in REFERENCE]
    del observed[1]
    boxes, missing = fit_one_missing(observed, REFERENCE)
    assert missing == [1]
    assert boxes[1] == pytest.approx([170.0, 192.0])
    with pytest.raises(ValueError):
        fit_one_missing(observed[:2], REFERENCE)
