"""macOS Vision OCR of score pages and per-voice lyric strips.

Page-level OCR merges adjacent SATB lyric rows, so `lyric_strip_clips`
cuts the text band under each vocal staff from reviewed staff boxes and
Vision reads each band on its own. The output is evidence for a human
reviewer, never an approved transcription. Needs `swiftc` (macOS only).
"""

from __future__ import annotations

import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path

SWIFT_SOURCE = Path(__file__).with_name("ocr_score_images.swift")
SATB = ("soprano", "alto", "tenor", "bass")


@dataclass(frozen=True)
class StripClip:
    page: int
    system: int
    voice: str
    top: float
    bottom: float


def lyric_strip_clips(
    staff_map: dict[str, list[list[float]]],
    *,
    staves_per_system: int,
    voices: tuple[str, ...] = SATB,
    depth: float = 23,
    min_height: float = 8,
) -> list[StripClip]:
    """The text band under each vocal staff, for every page and system.

    `staff_map` maps a 1-based page number (as a string) to its staff
    boxes top to bottom. The first `len(voices)` staves of each system are
    the vocal staves; any others (piano) only bound the band below. A
    band runs from just under its staff to `depth` points lower or to the
    next staff, whichever is nearer.
    """
    if len(voices) > staves_per_system:
        raise ValueError("More voices than staves in a system")
    clips = []
    for page in sorted(staff_map, key=int):
        staves = staff_map[page]
        if len(staves) % staves_per_system:
            raise ValueError(f"Page {page} needs {staves_per_system} staves per system, has {len(staves)}")
        for system in range(len(staves) // staves_per_system):
            for index, voice in enumerate(voices):
                staff = system * staves_per_system + index
                below = staves[staff + 1][0] if staff + 1 < len(staves) else None
                top = staves[staff][1] + 0.5
                bottom = top - 0.5 + depth if below is None else min(staves[staff][1] + depth, below - 1)
                if bottom - top < min_height:
                    raise ValueError(f"Narrow lyric strip: page {page}, system {system + 1}, {voice}")
                clips.append(StripClip(int(page), system + 1, voice, top, bottom))
    return clips


def line_text(lines: list[dict]) -> str:
    """One strip's recognized text, left to right."""
    return " ".join(item["text"] for item in sorted(lines, key=lambda item: item["x"]))


def compile_ocr_binary(work: Path) -> Path:
    """Build the Vision helper into `work`, with its module cache kept there."""
    cache = work / "module-cache"
    cache.mkdir(exist_ok=True)
    env = os.environ | {"SWIFT_MODULECACHE_PATH": str(cache), "CLANG_MODULE_CACHE_PATH": str(cache)}
    binary = work / "ocr-score-images"
    subprocess.run(["swiftc", str(SWIFT_SOURCE), "-o", str(binary)], check=True, env=env)
    return binary


def ocr_images(binary: Path, images: list[Path]) -> list[dict]:
    """One `{"path", "lines"}` read per image, in input order."""
    result = subprocess.run([str(binary), *map(str, images)], text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError(f"Vision OCR failed: {result.stderr.strip()}")
    reads = [json.loads(line) for line in result.stdout.splitlines()]
    if len(reads) != len(images):
        raise ValueError(f"Vision returned {len(reads)} reads for {len(images)} images")
    return reads
