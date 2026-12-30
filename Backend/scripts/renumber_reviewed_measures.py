"""Rebuild a MusicXML score with PDF-reviewed measure labels.

The manifest identifies source measures that do not advance the printed
measure count (pickups and alternate endings). This changes only measure
attributes; every note, rest, rhythm, lyric, and direction is preserved.
See `app.scoreimport.measures.relabel_measures`.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

from app.scoreimport.manifest import sha256_hex, verify_digest, write_candidate
from app.scoreimport.measures import printed_labels, relabel_measures


def run(manifest_path: Path, source_path: Path, pdf_path: Path, output_path: Path) -> dict:
    manifest = json.loads(manifest_path.read_text())
    source = source_path.read_bytes()
    pdf = pdf_path.read_bytes()
    verify_digest(source, manifest["source_musicxml_sha256"], "Source MusicXML")
    verify_digest(pdf, manifest["source_pdf_sha256"], "Source PDF")
    rows = manifest["uncounted_measures"]
    exceptions = {row["source_measure"]: row for row in rows}
    if len(exceptions) != len(rows):
        raise ValueError("Duplicate uncounted measure")
    total = manifest["source_measure_count"]
    mapping = printed_labels(total, {number: row["label"] for number, row in exceptions.items()})
    printed = sum(not implicit for _, implicit in mapping.values())
    if printed != manifest["printed_measure_count"]:
        raise ValueError(f"Expected {manifest['printed_measure_count']} printed measures, got {printed}")
    for number, label in manifest["landmarks"].items():
        if mapping[int(number)][0] != label:
            raise ValueError(f"Measure landmark {number} changed")
    candidate = relabel_measures(source, mapping)
    parts = len(re.findall(rb"<part id=", candidate))
    if parts != manifest["source_part_count"]:
        raise ValueError("Source part count changed")
    return write_candidate(output_path, candidate, {
        "piece": manifest["piece"],
        "source_musicxml_sha256": sha256_hex(source),
        "source_pdf_sha256": sha256_hex(pdf),
        "source_parts": parts,
        "source_measures_per_part": total,
        "printed_measures": printed,
        "uncounted_source_measures": [
            {"source": number, "label": row["label"], "reason": row["reason"]}
            for number, row in sorted(exceptions.items())
        ],
    })


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--pdf", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(run(args.manifest, args.source, args.pdf, args.output), indent=2))
