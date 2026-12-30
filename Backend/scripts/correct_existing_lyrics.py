"""Rebuild a reviewed lyric-text correction without altering the score notes.

Each correction identifies one existing lyric by part, measure, and its
zero-based lyric index within that measure. The old syllable must match.
See `app.scoreimport.lyrics.correct_lyrics`.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from xml.etree import ElementTree as ET

from app.scoreimport.lyrics import correct_lyrics
from app.scoreimport.manifest import sha256_hex, verify_digest, write_candidate


def build(manifest_path: Path, source_path: Path, pdf_path: Path, output_path: Path) -> dict:
    manifest = json.loads(manifest_path.read_text())
    source = source_path.read_bytes()
    pdf = pdf_path.read_bytes()
    verify_digest(source, manifest["source_musicxml_sha256"], "MusicXML source")
    verify_digest(pdf, manifest["source_pdf_sha256"], "PDF source")
    candidate = correct_lyrics(source, manifest["corrections"])
    tree = ET.fromstring(candidate)
    return write_candidate(output_path, candidate, {
        "piece": manifest["piece"],
        "source_musicxml_sha256": sha256_hex(source),
        "source_pdf_sha256": sha256_hex(pdf),
        "correction_count": len(manifest["corrections"]),
        "lyric_element_count": len(tree.findall(".//lyric")),
        "note_element_count": len(tree.findall(".//note")),
    })


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--pdf", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.manifest, args.source, args.pdf, args.output), indent=2))
