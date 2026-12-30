"""Tiny made-up MusicXML shaped like raw Audiveris output.

Each system starts with `<print new-system="yes">` (except the first) and
says whether a part's staff is printed with `staff-details print-object`;
a part not printed in a system holds measure rests there.
"""

from __future__ import annotations

from xml.etree import ElementTree as ET

CLEFS = {"G2": ("G", 2, 0), "G2-1": ("G", 2, -1), "F4": ("F", 4, 0)}
MEASURE = 16  # 4/4 at 4 divisions


def clef_xml(name: str, number: int | None = None) -> str:
    sign, line, octave = CLEFS[name]
    attr = f' number="{number}"' if number else ""
    return (f"<clef{attr}><sign>{sign}</sign><line>{line}</line>"
            + (f"<clef-octave-change>{octave}</clef-octave-change>" if octave else "") + "</clef>")


def sung(step: str, octave: int, text: str | None = "la", duration: int = 4, *, chord: bool = False) -> str:
    lyric = (f'<lyric number="1"><syllabic>single</syllabic><text>{text}</text></lyric>' if text else "")
    return ("<note>" + ("<chord/>" if chord else "")
            + f"<pitch><step>{step}</step><octave>{octave}</octave></pitch>"
            f"<duration>{duration}</duration><voice>1</voice><type>quarter</type>{lyric}</note>")


def line(notes: str, text: str | None = "la") -> str:
    """Four quarter notes from 'C5 D5 E5 F5'."""
    return "".join(sung(n[0], int(n[1:]), text) for n in notes.split())


def chords(pairs: str, text: str | None = "la") -> str:
    """Four two-note chords from 'C5/F4 D5/G4 ...', upper note first."""
    body = ""
    for pair in pairs.split():
        upper, lower = pair.split("/")
        body += sung(upper[0], int(upper[1:]), text) + sung(lower[0], int(lower[1:]), None, chord=True)
    return body


def measure_rest() -> str:
    return f'<note><rest measure="yes"/><duration>{MEASURE}</duration><voice>1</voice></note>'


def piano_body() -> str:
    return ("<note><pitch><step>C</step><octave>5</octave></pitch><duration>16</duration>"
            "<voice>1</voice><type>whole</type><staff>1</staff></note>"
            f"<backup><duration>{MEASURE}</duration></backup>"
            "<note><pitch><step>C</step><octave>3</octave></pitch><duration>16</duration>"
            "<voice>5</voice><type>whole</type><staff>2</staff></note>")


def audiveris_score(labels: dict[str, str], clefs: dict[str, str], systems: list[dict]) -> ET.Element:
    """Build a score from systems of `{part id: body}`.

    A body is a list of measure bodies, `(clef, bodies)` for a clef printed
    at that system's start, or None for a part not printed there. A part
    whose clef is "piano" has two staves and is always printed.
    """
    part_list = "".join(
        f'<score-part id="{pid}"><part-name>{label}</part-name><part-abbreviation>{label}</part-abbreviation>'
        f'<score-instrument id="{pid}-I1"><instrument-name>Voice</instrument-name></score-instrument></score-part>'
        for pid, label in labels.items()
    )
    parts = {pid: [] for pid in labels}
    number = 0
    for index, system in enumerate(systems):
        size = max(len(v[1] if isinstance(v, tuple) else v) for v in system.values() if v)
        for offset in range(size):
            number += 1
            for pid in labels:
                value = system.get(pid)
                clef_here = None
                if isinstance(value, tuple):
                    clef_here, value = value
                head = '<print new-system="yes"/>' if offset == 0 and index else ""
                attributes = ""
                if number == 1:
                    attributes += "<divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time>"
                    if clefs[pid] == "piano":
                        attributes += "<staves>2</staves>" + clef_xml("G2", 1) + clef_xml("F4", 2)
                    else:
                        attributes += clef_xml(clef_here or clefs[pid])
                elif clef_here and offset == 0:
                    attributes += clef_xml(clef_here)
                if offset == 0 and clefs[pid] != "piano":
                    shown = "yes" if value else "no"
                    attributes += f'<staff-details print-object="{shown}"/>'
                if clefs[pid] == "piano":
                    body = piano_body()
                else:
                    body = value[offset] if value else measure_rest()
                attrs = f"<attributes>{attributes}</attributes>" if attributes else ""
                parts[pid].append(f'<measure number="{number}">{head}{attrs}{body}</measure>')
    body = "".join(f'<part id="{pid}">' + "".join(ms) + "</part>" for pid, ms in parts.items())
    return ET.fromstring(f'<score-partwise version="4.0"><part-list>{part_list}</part-list>{body}</score-partwise>')
