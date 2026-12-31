"""Clean up a finished OMR score before it becomes a working draft.

Audiveris files staff text as lyrics, spreads one voice over several
parts and misreads tenor clefs (see `app/scoreimport/staff_text.py`,
`linking.py` and `clefs.py`). `clean_score` runs `strip_staff_text`,
`link_parts` then `snap_clefs` on the job's final MusicXML, rewrites it
in place with MIDI derived from the cleaned score, keeps the raw merge as
`score.raw.musicxml`, and writes `cleanup-report.json` next to it.

It never raises: on any failure the raw score stays the result, the
error goes in the report, and the report asks for review.
"""

from __future__ import annotations

import json
import logging
import shutil
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from xml.etree import ElementTree as ET

from app.omr.pipeline import _musicxml_to_midi
from app.scoreimport.clefs import snap_clefs
from app.scoreimport.linking import link_parts
from app.scoreimport.musicxml import PARTWISE_DOCTYPE, doctype_of, serialize
from app.scoreimport.staff_text import strip_staff_text

logger = logging.getLogger(__name__)

RAW_NAME = "score.raw.musicxml"
REPORT_NAME = "cleanup-report.json"


@dataclass
class CleanupReport:
    ok: bool = True
    error: str | None = None
    # Systems whose staves `link_parts` could not place on voices with
    # confidence, in score order: the Review step lists these first.
    low_confidence_systems: list[dict] = field(default_factory=list)
    link: dict | None = None
    clefs: dict | None = None
    # Lyrics dropped as staff text (dynamics, directions, numbers), by raw
    # part id: this runs before linking.
    staff_text: list[dict] | None = None

    @property
    def needs_review(self) -> bool:
        return not self.ok or bool(self.low_confidence_systems)

    def as_dict(self) -> dict:
        return {
            "ok": self.ok,
            "error": self.error,
            "needs_review": self.needs_review,
            "raw_musicxml": RAW_NAME,
            "low_confidence_systems": self.low_confidence_systems,
            "link": self.link,
            "clefs": self.clefs,
            "staff_text": self.staff_text,
        }


def report_path(output_dir: Path) -> Path:
    return output_dir / REPORT_NAME


def clean_score(musicxml_path: Path, midi_path: Path, output_dir: Path) -> CleanupReport:
    """Clean `musicxml_path` in place and rewrite `midi_path` from it.

    Re-running on the same job (a page re-run rewrites the raw merge)
    starts again from whatever `musicxml_path` holds now.
    """
    report = CleanupReport()
    try:
        data = musicxml_path.read_bytes()
        shutil.copyfile(musicxml_path, output_dir / RAW_NAME)
        root = ET.fromstring(data)
        if root.find("part") is not None:
            root, staff_text = strip_staff_text(root)
            root, link = link_parts(root)
            root, clefs = snap_clefs(root)
            report.link = {
                "changed": link.changed,
                "parts": [asdict(p) for p in link.parts],
                "notes": list(link.notes),
            }
            report.clefs = {"changes": [asdict(c) for c in clefs.changes], "kept": list(clefs.kept)}
            report.staff_text = [asdict(d) for d in staff_text.dropped]
            report.low_confidence_systems = [
                {**asdict(s), "system": s.system + 1} for s in link.uncertain
            ]
            # Build both files aside first, so a failure halfway leaves the
            # raw score and its MIDI untouched.
            with tempfile.TemporaryDirectory(dir=output_dir) as tmp:
                cleaned = Path(tmp) / "score.musicxml"
                cleaned.write_bytes(serialize(root, doctype=doctype_of(data) or PARTWISE_DOCTYPE))
                midi = _musicxml_to_midi(cleaned, Path(tmp))
                midi.replace(midi_path)
                cleaned.replace(musicxml_path)
    except Exception as exc:  # noqa: BLE001 - cleanup must never fail the job
        logger.exception("OMR cleanup failed for %s", musicxml_path)
        report = CleanupReport(ok=False, error=str(exc) or exc.__class__.__name__)
    try:
        report_path(output_dir).write_text(json.dumps(report.as_dict(), indent=2), encoding="utf-8")
    except Exception:  # noqa: BLE001
        logger.exception("Could not write the OMR cleanup report in %s", output_dir)
    return report
