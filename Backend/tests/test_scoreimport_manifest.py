"""Candidate reports must match their bytes and their manifest."""

import pytest

from app.scoreimport.manifest import (
    draft_file_name, load_report, resolve_source, sha256_hex, verify_candidate, verify_digest, write_candidate,
)
from tests.scoreimport_helpers import measure, pitched, score

LYRIC = pitched("C", 4, 16).replace("</note>", "<lyric><text>la</text></lyric></note>")


def _candidate(tmp_path, body=LYRIC, **report):
    data = score({"P1": [measure(1, body)]}).encode()
    path = tmp_path / "candidate.musicxml"
    write_candidate(path, data, {"source_pdf_sha256": "pdf", **report})
    return data, load_report(path)


def test_verify_candidate_counts_sung_lyrics(tmp_path):
    data, report = _candidate(tmp_path, total_lyrics=1)
    assert report["musicxml_sha256"] == sha256_hex(data)
    assert verify_candidate(data, report, {"source_pdf_sha256": "pdf", "draft_kind": "lyrics_generation"}) == 1


@pytest.mark.parametrize("change, message", [
    (lambda data, report, manifest: (data + b" ", report, manifest), "verification report"),
    (lambda data, report, manifest: (data, report, {**manifest, "source_pdf_sha256": "other"}), "source_pdf_sha256"),
    (lambda data, report, manifest: (data, {**report, "complete_review": False}, manifest), "unreviewed"),
    (lambda data, report, manifest: (data, {**report, "total_lyrics": 2}, manifest), "lyric count"),
    (lambda data, report, manifest: (data, report, {**manifest, "draft_kind": "other"}), "draft kind"),
])
def test_verify_candidate_refusals(tmp_path, change, message):
    data, report = _candidate(tmp_path)
    with pytest.raises(ValueError, match=message):
        verify_candidate(*change(data, report, {"source_pdf_sha256": "pdf"}))


def test_lyrics_draft_needs_sung_text(tmp_path):
    data, report = _candidate(tmp_path, body=pitched("C", 4, 16))
    with pytest.raises(ValueError, match="no sung text"):
        verify_candidate(data, report, {"source_pdf_sha256": "pdf", "draft_kind": "lyrics_generation"})


def test_digest_and_names(tmp_path):
    verify_digest(b"x", sha256_hex(b"x"), "PDF")
    with pytest.raises(ValueError, match="PDF changed"):
        verify_digest(b"y", sha256_hex(b"x"), "PDF")
    assert draft_file_name("Song.musicxml", "lyrics-and-measures") == "Song-lyrics-and-measures.musicxml"
    with pytest.raises(ValueError):
        draft_file_name("Song.musicxml", "Bad Suffix")
    (tmp_path / "beside.musicxml").write_text("x")
    assert resolve_source(tmp_path / "nowhere", tmp_path / "m.json", "a/b/beside.musicxml") == tmp_path / "beside.musicxml"
