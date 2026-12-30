"""OCR each vocal lyric strip in a scanned score separately.

Page-level OCR can merge adjacent SATB rows. A reviewed staff-box JSON
selects the four vocal strips per system, and Vision reads just the text
below each staff. The result remains evidence for page-image review.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

import pymupdf


VOICES = ("soprano", "alto", "tenor", "bass")


def run(pdf: Path, staff_file: Path, output: Path, scale: float) -> int:
    staff_map = json.loads(staff_file.read_text())
    source = Path(__file__).with_name("ocr_score_images.swift")
    with tempfile.TemporaryDirectory(prefix="sfcc-lyric-strips-") as temporary:
        work = Path(temporary)
        binary = work / "ocr-score-images"
        env = os.environ | {
            "SWIFT_MODULECACHE_PATH": str(work / "module-cache"),
            "CLANG_MODULE_CACHE_PATH": str(work / "module-cache"),
        }
        (work / "module-cache").mkdir()
        subprocess.run(["swiftc", str(source), "-o", str(binary)], check=True, env=env)
        images, keys = [], []
        with pymupdf.open(pdf) as doc:
            for page_number, page in enumerate(doc, 1):
                staves = staff_map[str(page_number)]
                if len(staves) % 6:
                    raise ValueError(f"Page {page_number} needs six staves per system")
                for system in range(len(staves) // 6):
                    for voice_index, voice in enumerate(VOICES):
                        staff = system * 6 + voice_index
                        bottom = staves[staff][1]
                        next_top = staves[staff + 1][0]
                        top = bottom + 0.5
                        end = min(bottom + 23, next_top - 1)
                        if end - top < 8:
                            raise ValueError(f"Narrow lyric strip: page {page_number}, system {system + 1}, {voice}")
                        clip = pymupdf.Rect(66, top, page.rect.width - 18, end)
                        image = work / f"p{page_number:02d}s{system + 1}{voice}.png"
                        page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=clip).save(image)
                        images.append(str(image))
                        keys.append((page_number, system + 1, voice))
        result = subprocess.run([str(binary), *images], text=True, capture_output=True)
        if result.returncode:
            raise RuntimeError(result.stderr.strip())
        reads = [json.loads(line) for line in result.stdout.splitlines()]
        if len(reads) != len(keys):
            raise ValueError(f"Vision returned {len(reads)} of {len(keys)} strips")
        rows = [
            {"page": page, "system": system, "voice": voice,
             "text": " ".join(item["text"] for item in sorted(read["lines"], key=lambda x: x["x"])),
             "lines": read["lines"]}
            for (page, system, voice), read in zip(keys, reads)
        ]
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps({"source_pdf": str(pdf), "staff_file": str(staff_file),
                                  "scale": scale, "rows": rows}, ensure_ascii=False, indent=2) + "\n")
    return len(rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--staffs", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--scale", type=float, default=4)
    args = parser.parse_args()
    print(f"OCR saved for {run(args.pdf, args.staffs, args.output, args.scale)} lyric strips")
