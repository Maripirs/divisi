"""Reconstruct printed words from classified lyric syllables.

A classifier splits one printed word across several note onsets, each
carrying a `syllabic` marker: single, begin, middle, or end. This module
reverses that split well enough to compare a manifest's syllables, or a
MusicXML note's lyrics, against the raw words a PDF lane prints.
"""

from __future__ import annotations

_CONTINUES = ("begin", "middle")
_STARTS = ("single", "begin")


def join_syllables_to_words(syllables: list[tuple[str, str]]) -> list[str]:
    """`syllables` is `(text, syllabic)` pairs in singing order.

    A single or begin syllable starts a new word. A begin or middle
    syllable's text has any trailing hyphen stripped before it joins the
    word; an end or single syllable's text is used as-is, punctuation and
    all, since it is the end of what a reader sees on the page.
    """
    words: list[str] = []
    for text, syllabic in syllables:
        piece = text[:-1] if syllabic in _CONTINUES and text.endswith("-") else text
        if syllabic in _STARTS or not words:
            words.append(piece)
        else:
            words[-1] += piece
    return words


SYLLABIC = ("single", "begin", "middle", "end")


def parse_syllables(
    line: str, *, separator: str = "|", skip: str | None = "_"
) -> list[tuple[str | None, str | None]]:
    """Split a reviewer's typed lyric line into `(text, syllabic)` slots.

    Words are whitespace separated and `separator` divides one word's
    syllables (`moun|tain,`). A leading separator continues a word from the
    previous slot (`|lone.` is an end syllable), a trailing one continues
    into the next (`a|` begins a word), so a word can straddle a system or
    page break. A bare `skip` token marks a sung note that takes no new
    syllable (a tied or melismatic continuation) and yields `(None, None)`.
    """
    result: list[tuple[str | None, str | None]] = []
    for word in line.split():
        if skip is not None and word == skip:
            result.append((None, None))
            continue
        leading = word.startswith(separator)
        trailing = word.endswith(separator)
        inner = word[len(separator):] if leading else word
        inner = inner[: -len(separator)] if trailing and inner else inner
        pieces = inner.split(separator)
        if any(not piece for piece in pieces):
            raise ValueError(f"Empty syllable in {word!r}")
        for index, piece in enumerate(pieces):
            starts = index == 0 and not leading
            ends = index == len(pieces) - 1 and not trailing
            kind = ("single" if starts and ends else "begin" if starts
                    else "end" if ends else "middle")
            result.append((piece, kind))
    return result


def check_syllabic_sequence(kinds: list[str]) -> None:
    """Raise unless `kinds` opens and closes every multi-syllable word.

    `kinds` is one part's syllabic values in singing order. A begin must
    be closed by an end before the next single or begin, and a middle or
    end needs an open word.
    """
    active = False
    for index, kind in enumerate(kinds):
        if kind not in SYLLABIC:
            raise ValueError(f"Invalid syllabic value {kind!r} at syllable {index}")
        if kind in ("single", "begin") and active:
            raise ValueError(f"Syllable {index} interrupts an open word")
        if kind in ("middle", "end") and not active:
            raise ValueError(f"Syllable {index} continues a word that never began")
        active = kind in ("begin", "middle")
    if active:
        raise ValueError("The last word is never closed")
