"""Tiny made-up MusicXML for the scoreimport tests."""

from __future__ import annotations

from xml.etree import ElementTree as ET


def pitched(step: str, octave: int, duration: int = 4, *, chord: bool = False, voice: str = "1",
            tie: str | None = None, alter: int = 0, kind: str = "quarter") -> str:
    return (
        "<note>" + ("<chord/>" if chord else "")
        + f"<pitch><step>{step}</step>" + (f"<alter>{alter}</alter>" if alter else "")
        + f"<octave>{octave}</octave></pitch><duration>{duration}</duration>"
        + (f'<tie type="{tie}"/>' if tie else "")
        + f"<voice>{voice}</voice><type>{kind}</type>"
        + (f'<notations><tied type="{tie}"/></notations>' if tie else "")
        + "</note>"
    )


def rest(duration: int = 4, voice: str = "1") -> str:
    return f"<note><rest/><duration>{duration}</duration><voice>{voice}</voice></note>"


def backup(duration: int) -> str:
    return f"<backup><duration>{duration}</duration></backup>"


def measure(number: int | str, body: str, *, divisions: int | None = None) -> str:
    attributes = (f"<attributes><divisions>{divisions}</divisions><time><beats>4</beats>"
                  "<beat-type>4</beat-type></time></attributes>") if divisions else ""
    return f'<measure number="{number}">{attributes}{body}</measure>'


def score(parts: dict[str, list[str]], *, divisions: int = 4) -> str:
    """Partwise MusicXML; the first measure of each part declares divisions."""
    names = "".join(f'<score-part id="{pid}"><part-name>{pid}</part-name></score-part>' for pid in parts)
    body = ""
    for pid, measures in parts.items():
        first, *rest_ = measures
        if "<attributes>" not in first:
            first = first.replace(">", f"><attributes><divisions>{divisions}</divisions></attributes>", 1)
        body += f'<part id="{pid}">' + first + "".join(rest_) + "</part>"
    return f'<score-partwise version="4.0"><part-list>{names}</part-list>{body}</score-partwise>'


def root(parts: dict[str, list[str]], **kwargs) -> ET.Element:
    return ET.fromstring(score(parts, **kwargs))
