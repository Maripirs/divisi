"""Insert reviewed choir syllables into the source MusicXML without rewriting notes.

The manifest uses consecutive printed measure ranges, one SATB entry per
system, and optional absolute onset offsets for PDF-checked melismas.
Onsets are chosen in music21 (slur-aware top line) and the lyrics are
written into the original file, so every other byte of the music stays.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from xml.etree import ElementTree as ET

from music21 import converter

from app.lyrics.aligned import select_lyric_onsets
from app.lyrics.inject import _match_parts_to_voices
from app.scoreimport.lyrics import xml_notes_for_onsets
from app.scoreimport.manifest import verify_digest, write_candidate
from app.scoreimport.measures import check_contiguous
from app.scoreimport.musicxml import add_lyric, divisions, doctype_of, music_fingerprint, serialize

BACKEND = Path(__file__).resolve().parents[1]
VOICES = ("soprano", "alto", "tenor", "bass")


def apply(manifest_path: Path, output: Path) -> dict:
    manifest = json.loads(manifest_path.read_text())
    source = BACKEND / manifest["source_musicxml"]
    pdf = BACKEND / manifest["source_pdf"]
    source_bytes = source.read_bytes()
    verify_digest(source_bytes, manifest["source_musicxml_sha256"], "Reviewed MusicXML source")
    verify_digest(pdf.read_bytes(), manifest["source_pdf_sha256"], "Reviewed PDF source")
    root = ET.fromstring(source_bytes)
    raw_parts = root.findall("part")
    if len(raw_parts) < 4:
        raise ValueError("Source lacks four choir parts")
    originals = [music_fingerprint(part) for part in raw_parts]
    parsed = _match_parts_to_voices(converter.parse(str(source)))
    ticks = divisions(raw_parts[0])
    segments = manifest["segments"]
    if segments[0]["measure_start"] not in (0, 1):
        raise ValueError("Review does not start at the first measure")
    check_contiguous(segments)
    claimed = set()
    summary = []
    for segment in segments:
        start, end = segment["measure_start"], segment["measure_end"]
        voices = {entry["voice"]: entry for entry in segment["voices"]}
        if set(voices) != set(VOICES):
            raise ValueError(f"Missing choir voice at page {segment.get('page')} system {segment.get('system')}")
        for index, voice in enumerate(VOICES):
            entry = voices[voice]
            selected = list(select_lyric_onsets(parsed[voice], start, end))
            if "onset_offsets" in entry:
                allowed = {round(float(offset), 6) for offset in entry["onset_offsets"]}
                if not allowed <= {round(float(onset.offset), 6) for onset in selected}:
                    raise ValueError(f"Unknown reviewed onset for {voice} at {start}-{end}")
                selected = [onset for onset in selected if round(float(onset.offset), 6) in allowed]
            syllables = entry["syllables"]
            if len(selected) != len(syllables):
                raise ValueError(f"{voice} at {start}-{end}: {len(syllables)} syllables for {len(selected)} notes")
            for (number, tick, note), syllable in zip(
                xml_notes_for_onsets(raw_parts[index], parsed[voice], selected, ticks), syllables
            ):
                if (voice, number, tick) in claimed:
                    raise ValueError(f"Duplicate lyric onset: {(voice, number, tick)}")
                claimed.add((voice, number, tick))
                add_lyric(note, syllable["text"], syllable["syllabic"])
            summary.append({"page": segment.get("page"), "system": segment.get("system"),
                            "voice": voice, "lyrics": len(syllables)})
    last = max(int(measure.get("number")) for measure in raw_parts[0].findall("measure"))
    if segments[-1]["measure_end"] != last:
        raise ValueError("PDF review does not cover the complete score")
    for part, original in zip(raw_parts, originals):
        if music_fingerprint(part) != original:
            raise ValueError(f"Source music changed in {part.get('id')}")
    data = serialize(root, doctype=doctype_of(source_bytes))
    return write_candidate(output, data, {
        "source_musicxml_sha256": manifest["source_musicxml_sha256"],
        "source_pdf_sha256": manifest["source_pdf_sha256"],
        "total_lyrics": len(claimed), "complete_review": True,
        "systems": len(segments), "entries": summary,
    })


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps({k: v for k, v in apply(args.manifest, args.output).items() if k != "entries"}, indent=2))
