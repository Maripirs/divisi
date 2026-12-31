"""Turn an OMR transcription and a reviewer's notes into a draft score.

The PDF-to-score pipeline (Audiveris job, working draft, Review & edit)
and the local review scripts share these steps. Each works on MusicXML as
an ElementTree root or bytes plus plain data (part ids, measure ranges,
typed lyric lines), never on one piece's file paths or checksums.

- `musicxml.py`: ElementTree basics: note onsets in divisions, pitch
  numbers, lyric elements, music-only fingerprints, serialization.
- `measures.py`: printed measure labels, page/system maps, and merging an
  OMR transcription's measures into another score.
- `parts.py`: part-list edits, one written voice out of a shared staff,
  chord splits onto singer desks, condensed SA/TB staves to SATB.
- `linking.py`: one voice's staves across systems into one part (raw
  Audiveris splits a voice whenever its printed label changes), condensed
  staves onto their voices.
- `clefs.py`: each choir part in its voice's clef, with notes read under a
  missed treble 8vb moved back to sounding pitch.
- `staff_text.py`: dynamics, directions and numbers OCR filed as lyrics,
  dropped.
- `lyrics.py`: typed lyric lanes onto note attacks, music21 onsets onto
  raw XML notes, and addressed corrections of existing lyric text.
- `manifest.py`: source checksums and candidate verification reports.
- `staffs.py`: staff boxes on scanned pages, with gaps filled from a
  complete reference page.
- `vision_ocr.py`: macOS Vision OCR of whole pages or per-voice lyric
  strips (a local review aid; the server never runs it).
"""
