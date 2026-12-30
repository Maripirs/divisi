"""Staff boxes on scanned score pages.

A box is a staff's (top, bottom) y position in PDF points. Scans often
hide a staff line, so detection can miss a staff; a complete reference
page with the same layout supplies the expected position. The result is
a reviewed `staff_overrides` input for `app.lyrics.staff_pdf`.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pymupdf

from app.lyrics.staff_pdf import _cluster_lines

Box = tuple[float, float]


def hough_boxes(page: pymupdf.Page) -> list[Box]:
    """Detect staves from long, nearly horizontal lines (tolerates a slanted scan)."""
    import cv2

    pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), colorspace=pymupdf.csGRAY)
    image = np.frombuffer(pix.samples, dtype=np.uint8).reshape((pix.height, pix.width))
    dark = (image < 180).astype(np.uint8) * 255
    lines = cv2.HoughLinesP(dark, 1, np.pi / 1800, threshold=80,
                            minLineLength=int(pix.width * 0.4), maxLineGap=20)
    if lines is None:
        return []
    candidates = sorted(
        ((y1 + y2) / 4, int(x2 - x1))
        for x1, y1, x2, y2 in lines.reshape(-1, 4)
        if abs(y2 - y1) / (abs(x2 - x1) + 1) < 0.04
    )
    clusters: list[list[tuple[float, int]]] = []
    for y, length in candidates:
        if clusters and y - clusters[-1][-1][0] < 2.4:
            clusters[-1].append((y, length))
        else:
            clusters.append([(y, length)])
    ys = [sum(y * length for y, length in cluster) / sum(length for _, length in cluster)
          for cluster in clusters]
    return _cluster_lines(ys)


def fill_from_reference(
    observed: list[Box], reference: list[Box], staves_per_system: int, *, max_missing: int = 3,
) -> tuple[list[list[float]], list[int]]:
    """Fill missing staves by matching observed boxes to a reference layout.

    Each observed staff is matched to the nearest reference staff after a
    page-wide vertical shift; a missing one takes the reference position
    moved by its own system's shift. Returns boxes and missing indices.
    """
    expected = len(reference)
    if len(observed) == expected:
        return [[float(a), float(b)] for a, b in observed], []
    if len(observed) < expected - max_missing:
        raise ValueError(f"Only {len(observed)} of {expected} staff boxes detected")
    ref_tops = [top for top, _ in reference]
    offsets = [top - min(ref_tops, key=lambda r: abs(top - r)) for top, _ in observed]
    shift = float(np.median(offsets))
    assigned: dict[int, Box] = {}
    for box in observed:
        index = min(range(expected), key=lambda i: abs(box[0] - ref_tops[i] - shift))
        if abs(box[0] - ref_tops[index] - shift) > 18 or index in assigned:
            raise ValueError(f"Cannot assign staff at {box[0]:.1f} to reference")
        assigned[index] = box
    missing = [i for i in range(expected) if i not in assigned]
    recovered: list[list[float]] = []
    for i, (top, bottom) in enumerate(reference):
        if i in assigned:
            recovered.append([float(assigned[i][0]), float(assigned[i][1])])
        else:
            system = i // staves_per_system
            deltas = [assigned[j][0] - reference[j][0] for j in assigned if j // staves_per_system == system]
            local = float(np.median(deltas)) if deltas else shift
            recovered.append([top + local, bottom + local])
    return recovered, missing


def fit_one_missing(observed: list[Box], reference: list[Box], *, max_residual: float = 12) -> tuple[list[list[float]], list[int]]:
    """Recover at most one missing staff with a linear fit to the reference.

    Tries each reference staff as the missing one, fits observed tops to
    the rest (scale and shift, for a scan at a slightly different size)
    and keeps the best fit. Refuses a fit off by more than `max_residual`.
    """
    expected = len(reference)
    if len(observed) == expected:
        return [[float(a), float(b)] for a, b in observed], []
    if len(observed) != expected - 1:
        raise ValueError(f"Expected {expected - 1} or {expected} staff boxes, got {len(observed)}")
    ref = np.array([top for top, _ in reference])
    obs = np.array([top for top, _ in observed])
    candidates = []
    for missing in range(expected):
        kept = np.delete(ref, missing)
        slope, shift = np.polyfit(kept, obs, 1)
        error = float(np.sqrt(np.mean((obs - (slope * kept + shift)) ** 2)))
        candidates.append((error, missing, slope, shift))
    error, missing, slope, shift = min(candidates)
    if error > max_residual:
        raise ValueError(f"Staff recovery residual {error:.1f} points")
    result = [[float(a), float(b)] for a, b in observed]
    result.insert(missing, [float(slope * reference[missing][0] + shift),
                            float(slope * reference[missing][1] + shift)])
    return result, [missing]


def recover_pdf_staffs(
    pdf: Path, reference_page: int, staves_per_system: int, systems_per_page: int,
) -> tuple[dict[str, list[list[float]]], dict[str, list[int]]]:
    """Staff boxes for every page, keyed by 1-based page number.

    Pages before the reference page that show exactly one system (a title
    page) are kept as detected. Returns boxes and inferred staff indices.
    """
    with pymupdf.open(pdf) as doc:
        reference = hough_boxes(doc[reference_page - 1])
        expected = staves_per_system * systems_per_page
        if len(reference) != expected:
            raise ValueError(f"Reference page has {len(reference)} staves, expected {expected}")
        boxes, missing_by_page = {}, {}
        for number, page in enumerate(doc, 1):
            observed = hough_boxes(page)
            if number < reference_page and len(observed) == staves_per_system:
                rows, missing = [[float(a), float(b)] for a, b in observed], []
            else:
                rows, missing = fill_from_reference(observed, reference, staves_per_system)
            boxes[str(number)] = rows
            if missing:
                missing_by_page[str(number)] = missing
        return boxes, missing_by_page
