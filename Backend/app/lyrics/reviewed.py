"""Build a choral MusicXML candidate from a reviewed lyric manifest.

A manifest divides the score into PDF-checked segments (one per printed
system) with SATB syllables, optional reviewed onset choices and score
repairs (see `apply_score_repairs`). The candidate is written by music21,
then read back and compared so an export that merges notes or drops a
lyric fails here rather than in review.
"""

from __future__ import annotations

import copy
import re
from collections import Counter
from fractions import Fraction
from pathlib import Path
from xml.etree import ElementTree

from music21 import converter, expressions, note, stream

from app.lyrics.aligned import _targeted_onsets, inject_aligned_segments
from app.lyrics.inject import _match_parts_to_voices
from app.lyrics.text import SYLLABIC

VOICES = ("soprano", "alto", "tenor", "bass")


def check_segments(segments: list[dict]) -> None:
    """Ordered, non-overlapping segments with one valid entry per SATB voice."""
    last_end = -1
    for segment in segments:
        start, end = segment["measure_start"], segment["measure_end"]
        if not isinstance(start, int) or not isinstance(end, int) or start < 0 or start <= last_end or end < start:
            raise ValueError(f"Overlapping or unordered measure range: {start}-{end}")
        last_end = end
        voices = segment["voices"]
        if {v["voice"] for v in voices} != set(VOICES) or len(voices) != len(VOICES):
            raise ValueError(f"Measure {start}-{end} needs one entry for each SATB voice")
        for entry in voices:
            for syllable in entry["syllables"]:
                if not syllable.get("text", "").strip() or syllable.get("syllabic") not in SYLLABIC:
                    raise ValueError(f"Invalid syllable in measure {start}-{end}: {syllable}")


def check_full_coverage(score: stream.Score, segments: list[dict]) -> None:
    max_measure = max(m.number for p in score.parts for m in p.getElementsByClass("Measure"))
    if segments[0]["measure_start"] not in (0, 1) or segments[-1]["measure_end"] != max_measure:
        raise ValueError(f"Segments do not cover all measures through {max_measure}")
    if any(a["measure_end"] + 1 != b["measure_start"] for a, b in zip(segments, segments[1:])):
        raise ValueError("Segments leave uncovered measures")


def _at(value) -> Fraction:
    return Fraction(str(value)).limit_denominator(10080)


def apply_score_repairs(score: stream.Score, repairs: list[dict]) -> None:
    """Apply reviewed note repairs that the PDF shows.

    A repair names its event by voice, measure, absolute offset and
    duration, so a changed source fails instead of moving the repair onto
    another note. Kinds: `remove_ties` (`offsets`, optional `pitch` and
    `expected_count`), `split_note` (`pitch`, `durations`) and
    `replace_rest` (`pitch`).
    """
    parts = _match_parts_to_voices(score)
    for repair in repairs:
        part = parts[repair["voice"]]
        measure = part.measure(repair["measure"])
        where = f"{repair['voice']} m{repair['measure']}"
        if repair["kind"] == "remove_ties":
            for value in repair["offsets"]:
                at = _at(value)
                matches = [
                    element for element in measure.recurse().notes
                    if _at(float(element.getOffsetInHierarchy(part))) == at
                    and (not repair.get("pitch") or element.pitch.nameWithOctave == repair["pitch"])
                ]
                expected_count = repair.get("expected_count", 1)
                if len(matches) != expected_count or any(not isinstance(n, note.Note) for n in matches):
                    raise ValueError(f"Score repair needs {expected_count} note(s) at {where} @{at}")
                for original in matches:
                    if original.tie is None:
                        raise ValueError(f"Score repair source tie changed at {where} @{at}")
                    original.tie = None
            continue
        at = _at(repair["offset"])
        matches = [element for element in measure.notesAndRests
                   if _at(float(element.getOffsetInHierarchy(part))) == at]
        if len(matches) != 1:
            raise ValueError(f"Score repair needs one event at {where} @{at}")
        original = matches[0]
        expected = Fraction(repair["expected_duration"])
        if _at(original.quarterLength) != expected:
            raise ValueError(f"Score repair duration changed at {where} @{at}")
        if repair["kind"] == "split_note":
            if not isinstance(original, note.Note) or original.pitch.nameWithOctave != repair["pitch"]:
                raise ValueError(f"Score repair source note changed at {where} @{at}")
            durations = [Fraction(value) for value in repair["durations"]]
            if sum(durations) != expected:
                raise ValueError("Score repair note durations do not sum to the original")
            local_at = original.offset
            measure.remove(original)
            elapsed = Fraction(0)
            for index, length in enumerate(durations):
                replacement = copy.deepcopy(original)
                replacement.quarterLength = length
                replacement.tie = copy.deepcopy(original.tie) if index == len(durations) - 1 else None
                replacement.lyrics = []
                measure.insert(float(local_at + elapsed), replacement)
                elapsed += length
        elif repair["kind"] == "replace_rest":
            if not isinstance(original, note.Rest):
                raise ValueError(f"Score repair source rest changed at {where} @{at}")
            local_at = original.offset
            measure.remove(original)
            measure.insert(local_at, note.Note(repair["pitch"], quarterLength=expected))
        else:
            raise ValueError(f"Unknown score repair: {repair['kind']}")


def clear_choral_lyrics(score: stream.Score) -> None:
    for part in _match_parts_to_voices(score).values():
        for element in part.recurse().notes:
            element.lyrics = []


def remove_unexportable_arpeggios(score: stream.Score) -> int:
    """Drop single-note arpeggio marks from malformed OMR, which music21 cannot export."""
    invalid = [spanner for spanner in score.recurse().getElementsByClass(expressions.ArpeggioMarkSpanner)
               if len(spanner.getSpannedElements()) < 2]
    for spanner in invalid:
        spanner.activeSite.remove(spanner)
    return len(invalid)


def preserve_source_parts(source_xml: str, candidate_xml: str, indices: list[int]) -> str:
    """Put untouched parts back byte for byte where music21 rewrote their ties."""
    source_parts = ElementTree.fromstring(source_xml).findall("part")
    for index in indices:
        part_id = source_parts[index].get("id")
        pattern = rf'<part id="{re.escape(part_id)}">.*?</part>'
        original = re.findall(pattern, source_xml, flags=re.DOTALL)
        generated = re.findall(pattern, candidate_xml, flags=re.DOTALL)
        if len(original) != 1 or len(generated) != 1:
            raise ValueError(f"Cannot preserve source part {part_id}")
        candidate_xml = candidate_xml.replace(generated[0], original[0], 1)
    return candidate_xml


def carry_header_comments(source_xml: str, candidate_xml: str) -> str:
    """Copy comments before `<score-partwise>` (provenance notes) into the candidate."""
    comments = re.findall(r"<!--.*?-->", source_xml.split("<score-partwise", 1)[0], flags=re.DOTALL)
    if not comments:
        return candidate_xml
    declaration, remainder = candidate_xml.split("\n", 1)
    return declaration + "\n" + "\n".join(comments) + "\n" + remainder


def _note_events(part) -> Counter:
    return Counter(
        (element.measureNumber, round(float(element.getOffsetInHierarchy(part)), 6),
         tuple(p.nameWithOctave for p in element.pitches), round(float(element.quarterLength), 6))
        for element in part.recurse().notes
    )


def _lyric_events(part) -> Counter:
    return Counter(
        (round(float(element.getOffsetInHierarchy(part)), 6), tuple(p.nameWithOctave for p in element.pitches),
         lyric.text, lyric.syllabic or "single")
        for element in part.recurse().notes for lyric in element.lyrics
    )


def verify_roundtrip(score: stream.Score, written: stream.Score, report: list[dict]) -> None:
    """Catch note merges and dropped lyrics between the built and written score."""
    if len(score.parts) != len(written.parts):
        raise ValueError("MusicXML export changed the part count")
    for index, (original, reread) in enumerate(zip(score.parts, written.parts)):
        if _note_events(original) != _note_events(reread):
            raise ValueError(f"MusicXML export changed note events in part {index + 1}")
        if _lyric_events(original) != _lyric_events(reread):
            raise ValueError(f"MusicXML export changed lyric text or placement in part {index + 1}")
    for voice, part in _match_parts_to_voices(written).items():
        expected = sum(row["syllables"] for row in report if row["voice"] == voice)
        actual = sum(len(element.lyrics) for element in part.recurse().notes)
        if expected != actual:
            raise ValueError(f"MusicXML export changed {voice} lyrics: {expected} planned, {actual} written")


def add_supplementary_lines(score: stream.Score, lines: list[dict]) -> list[dict]:
    """Second lyric rows on exact targeted notes (see `_targeted_onsets`)."""
    report = []
    parts = _match_parts_to_voices(score)
    for extra in lines:
        onsets = _targeted_onsets(parts[extra["voice"]], extra["measure_start"], extra["measure_end"],
                                  extra["onset_targets"])
        syllables = extra["syllables"]
        if len(onsets) != len(syllables):
            raise ValueError(f"Supplementary {extra['voice']} lyric count changed")
        for onset, syllable in zip(onsets, syllables):
            if onset.element.lyrics:
                raise ValueError("Supplementary lyric would replace a primary line")
            onset.element.addLyric(syllable["text"])
            onset.element.lyrics[-1].syllabic = syllable["syllabic"]
        report.append({"voice": extra["voice"], "measure_start": extra["measure_start"],
                       "measure_end": extra["measure_end"], "onsets": len(onsets),
                       "syllables": len(syllables), "supplementary": True})
    return report


def build_reviewed_candidate(manifest: dict, music: Path, output: Path) -> dict:
    """Write the manifest's lyric candidate for `music` to `output`.

    The caller has already checked the source hashes. Returns the
    alignment summary; the caller adds hashes and writes the report.
    """
    segments = manifest["segments"]
    check_segments(segments)
    score = converter.parse(str(music))
    apply_score_repairs(score, manifest.get("score_repairs", []))
    removed_arpeggios = remove_unexportable_arpeggios(score)
    clear_choral_lyrics(score)
    score.metadata.title = manifest.get("score_title", manifest["piece"])
    if manifest.get("composer"):
        score.metadata.composer = manifest["composer"]
    check_full_coverage(score, segments)
    report = inject_aligned_segments(score, segments)
    report += add_supplementary_lines(score, manifest.get("supplementary_lines", []))
    output.parent.mkdir(parents=True, exist_ok=True)
    score.write("musicxml", fp=str(output))
    source_xml = music.read_text()
    candidate = preserve_source_parts(source_xml, output.read_text(), manifest.get("preserve_source_part_indices", []))
    output.write_text(carry_header_comments(source_xml, candidate))
    verify_roundtrip(score, converter.parse(str(output)), report)
    return {
        "systems": len(segments),
        "removed_unexportable_arpeggios": removed_arpeggios,
        "lyrics_by_voice": {voice: sum(row["syllables"] for row in report if row["voice"] == voice)
                            for voice in sorted(VOICES)},
        "alignment": report,
    }
