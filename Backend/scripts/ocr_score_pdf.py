"""Render a score PDF and OCR it with macOS Vision, one JSON line per page.

This is an evidence extractor for scanned PDFs. Review every line against
the PDF before turning it into MusicXML lyrics.
"""

from __future__ import annotations

import argparse
import json
import tempfile
from pathlib import Path

import pymupdf

from app.scoreimport.vision_ocr import compile_ocr_binary, ocr_images


def ocr_pdf(pdf: Path, output: Path, *, scale: float = 2) -> int:
    with tempfile.TemporaryDirectory(prefix="score-ocr-") as temporary:
        work = Path(temporary)
        binary = compile_ocr_binary(work)
        images = []
        with pymupdf.open(pdf) as doc:
            for index, page in enumerate(doc):
                image = work / f"page-{index + 1:04d}.png"
                page.get_pixmap(matrix=pymupdf.Matrix(scale, scale)).save(image)
                images.append(image)
        reads = ocr_images(binary, images)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text("".join(json.dumps(read, ensure_ascii=False) + "\n" for read in reads))
    return len(reads)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--scale", type=float, default=2, help="PDF rendering scale for OCR")
    args = parser.parse_args()
    print(f"OCR saved for {ocr_pdf(args.pdf, args.output, scale=args.scale)} pages")
