"""Source checksums and candidate verification for reviewed score drafts.

A review manifest pins the exact source MusicXML and PDF by SHA-256, and
a built candidate carries a `<candidate>.report.json` naming its own
hash. Checking both before a draft is stored means a changed source or
a hand-edited candidate fails loudly instead of landing in review.
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path, PurePath
from xml.etree import ElementTree as ET

from app.scoreimport.musicxml import sung_lyric_count

_SUFFIX = re.compile(r"[a-z0-9-]+")
DRAFT_KINDS = (None, "lyrics_generation")


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def verify_digest(data: bytes, expected: str, label: str) -> None:
    actual = sha256_hex(data)
    if actual != expected:
        raise ValueError(f"{label} changed: sha256 {actual} != {expected}")


def report_path(candidate: Path) -> Path:
    return candidate.with_suffix(candidate.suffix + ".report.json")


def write_candidate(output: Path, data: bytes, report: dict) -> dict:
    """Write candidate bytes and its report, adding the candidate's hash."""
    report = {**report, "musicxml_sha256": sha256_hex(data)}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(data)
    report_path(output).write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
    return report


def load_report(candidate: Path) -> dict:
    return json.loads(report_path(candidate).read_text())


def verify_candidate(candidate: bytes, report: dict, manifest: dict, *, fields: tuple[str, ...] = ("source_pdf_sha256",)) -> int:
    """Check a candidate against its report and the manifest; return its sung lyric count.

    `fields` are the source hashes the report must share with the manifest.
    An incomplete review, a lyric count that differs from the report, or a
    lyrics draft with no sung text is refused.
    """
    if report.get("musicxml_sha256") != sha256_hex(candidate):
        raise ValueError("Candidate differs from its verification report")
    for name in fields:
        if report.get(name) != manifest.get(name):
            raise ValueError(f"Candidate report differs from manifest: {name}")
    if report.get("complete_review") is False:
        raise ValueError("Candidate still has unreviewed lanes")
    lyrics = sung_lyric_count(ET.fromstring(candidate))
    if "total_lyrics" in report and lyrics != report["total_lyrics"]:
        raise ValueError("Candidate lyric count differs from its verification report")
    kind = manifest.get("draft_kind")
    if kind not in DRAFT_KINDS:
        raise ValueError(f"Unsupported review draft kind: {kind!r}")
    if kind == "lyrics_generation" and lyrics == 0:
        raise ValueError("Lyrics draft has no sung text")
    return lyrics


def draft_file_name(base_name: str, suffix: str) -> str:
    """`<stem of base_name>-<suffix>.musicxml`, for a draft's download name."""
    if not _SUFFIX.fullmatch(suffix):
        raise ValueError(f"Invalid draft filename suffix: {suffix!r}")
    return f"{PurePath(base_name).stem}-{suffix}.musicxml"


def resolve_source(backend: Path, manifest_path: Path, relative: str) -> Path:
    """A manifest's source path: under the Backend root, else beside the manifest."""
    path = backend / relative
    if path.exists():
        return path
    return manifest_path.parent / PurePath(relative).name
