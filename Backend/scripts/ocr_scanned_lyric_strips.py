"""OCR each vocal lyric strip in a scanned score separately.

Page-level OCR can merge adjacent SATB rows. A reviewed staff-box JSON
selects the vocal strips per system, and Vision reads just the text
below each staff. The result remains evidence for page-image review.
See `app.scoreimport.vision_ocr`.
"""

from __future__ import annotations

import argparse
import json
import tempfile
from pathlib import Path

import pymupdf

from app.scoreimport.vision_ocr import compile_ocr_binary, line_text, lyric_strip_clips, ocr_images


def run(pdf: Path, staff_file: Path, output: Path, scale: float, *, staves_per_system: int,
        left: float, right: float) -> int:
    clips = lyric_strip_clips(json.loads(staff_file.read_text()), staves_per_system=staves_per_system)
    with tempfile.TemporaryDirectory(prefix="lyric-strips-") as temporary:
        work = Path(temporary)
        binary = compile_ocr_binary(work)
        images = []
        with pymupdf.open(pdf) as doc:
            for clip in clips:
                page = doc[clip.page - 1]
                image = work / f"p{clip.page:02d}s{clip.system}{clip.voice}.png"
                rect = pymupdf.Rect(left, clip.top, page.rect.width - right, clip.bottom)
                page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=rect).save(image)
                images.append(image)
        reads = ocr_images(binary, images)
    rows = [{"page": clip.page, "system": clip.system, "voice": clip.voice,
             "text": line_text(read["lines"]), "lines": read["lines"]}
            for clip, read in zip(clips, reads)]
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
    parser.add_argument("--staves-per-system", type=int, default=6,
                        help="Staves per system; the first four are SATB, the rest accompaniment")
    parser.add_argument("--left", type=float, default=66, help="Left crop in points (skips staff labels)")
    parser.add_argument("--right", type=float, default=18, help="Right crop in points")
    args = parser.parse_args()
    count = run(args.pdf, args.staffs, args.output, args.scale, staves_per_system=args.staves_per_system,
                left=args.left, right=args.right)
    print(f"OCR saved for {count} lyric strips")
