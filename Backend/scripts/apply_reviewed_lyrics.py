"""Rebuild a choral MusicXML candidate from reviewed, PDF-sourced segments.

Usage from Backend/: .venv/bin/python scripts/apply_reviewed_lyrics.py \
  lyric_runs/<group>/<piece>.json --output /tmp/<piece>-lyrics.musicxml

This command has no network or database side effects. It checks source
hashes and every segment's syllable/onset count before writing anything.
The reviewed JSON is the durable record of PDF transcription and any
manual note-offset corrections, so the same candidate can be recreated.
See `app.lyrics.reviewed` for the manifest format.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.lyrics.reviewed import build_reviewed_candidate
from app.scoreimport.manifest import report_path, sha256_hex, verify_digest

BACKEND = Path(__file__).resolve().parents[1]


def run(manifest_path: Path, output: Path, pdf: Path | None = None) -> dict:
    manifest = json.loads(manifest_path.read_text())
    music = BACKEND / manifest["source_musicxml"]
    verify_digest(music.read_bytes(), manifest["source_musicxml_sha256"], f"MusicXML source {music}")
    if pdf is not None:
        verify_digest(pdf.read_bytes(), manifest["source_pdf_sha256"], f"PDF source {pdf}")
    built = build_reviewed_candidate(manifest, music, output)
    result = {
        "piece": manifest["piece"],
        "musicxml": str(output),
        "musicxml_sha256": sha256_hex(output.read_bytes()),
        "source_pdf_sha256": manifest["source_pdf_sha256"],
        **built,
    }
    report_path(output).write_text(json.dumps(result, indent=2) + "\n")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--pdf", type=Path, help="Verify the local source PDF against its recorded hash")
    args = parser.parse_args()
    result = run(args.manifest, args.output, args.pdf)
    print(json.dumps({k: v for k, v in result.items() if k != "alignment"}, indent=2))
