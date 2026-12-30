"""Recover a scanned score's staff boxes using long, slightly slanted lines.

Use the generated JSON as a reviewed ``--staff-overrides`` input for
``extract_lyric_lanes.py``. A reference page with a complete staff grid
supplies the expected vertical layout when the scan hides a line.
See `app.scoreimport.staffs`.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.scoreimport.staffs import recover_pdf_staffs


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--reference-page", type=int, required=True)
    parser.add_argument("--staves-per-system", type=int, required=True)
    parser.add_argument("--systems-per-page", type=int, required=True)
    args = parser.parse_args()
    boxes, gaps = recover_pdf_staffs(args.pdf, args.reference_page, args.staves_per_system, args.systems_per_page)
    args.output.write_text(json.dumps(boxes, indent=2) + "\n")
    print(f"Recovered {len(boxes)} pages; manually review inferred staff indices: {gaps}")
