"""Staff text filed as lyrics (tiny made-up Audiveris-shaped scores)."""

from xml.etree import ElementTree as ET

from app.scoreimport.musicxml import music_fingerprint
from app.scoreimport.staff_text import strip_staff_text, tokens, word_kind
from tests.scoreimport_helpers import measure, root


def sung(text: str, y: int = -80, number: str = "1", syllabic: str = "single") -> str:
    """A quarter C5 carrying one lyric at height `y` (tenths)."""
    return (f'<note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration>'
            f'<voice>1</voice><type>quarter</type><lyric number="{number}" default-y="{y}">'
            f'<syllabic>{syllabic}</syllabic><text>{text}</text></lyric></note>')


def bar(number: int, *lyrics: str) -> str:
    return measure(number, "".join(lyrics))


def lyrics(score: ET.Element) -> list[str]:
    return [lyric.findtext("text") for lyric in score.iter("lyric")]


def test_word_kinds():
    assert [word_kind(w) for w in ("mp", "lllf", "rnf", "ff", "cresc", "dim", "rit", "7")] == [
        "dynamic", "dynamic", "dynamic", "dynamic", "direction", "direction", "direction", "number"]
    assert [word_kind(w) for w in ("piu", "poco", "a", "dolce", "smoothly", "sehr")] == ["ambiguous"] * 6
    assert [word_kind(w) for w in ("la", "cry", "mo", "o", "y", "lil", "ooo", "mm")] == [None] * 8


def test_tokens_fold_case_accents_punctuation_and_ligatures():
    assert tokens("’lllf") == ["lllf"]
    assert tokens("(mf)") == ["mf"]
    assert tokens("Più") == ["piu"]
    assert tokens("smoothly ,") == ["smoothly"]
    assert tokens("daﬁ") == ["dafi"]
    assert tokens("cresc.") == ["cresc"]


def test_dynamics_and_directions_go_and_sung_syllables_stay():
    score = root({"P1": [
        bar(1, sung("La"), sung("mp", y=-120, number="2"), sung("cry"), sung("cresc.", y=-120, number="2")),
        bar(2, sung("mo"), sung("sa"), sung("dim."), sung("’lllf")),
        bar(3, sung("Her"), sung("7"), sung("Jack,")),
    ]})
    before = music_fingerprint(score)

    cleaned, report = strip_staff_text(score)

    assert lyrics(cleaned) == ["La", "cry", "mo", "sa", "Her", "Jack,"]
    assert [(d.measure, d.text, d.reason) for d in report.dropped] == [
        ("1", "mp", "dynamic"), ("1", "cresc.", "direction"), ("2", "dim.", "direction"),
        ("2", "’lllf", "dynamic"), ("3", "7", "number")]
    assert music_fingerprint(cleaned) == before
    assert len(lyrics(score)) == 11  # the input is left alone


def test_ambiguous_words_go_only_next_to_a_direction_on_the_same_text_line():
    score = root({"P1": [
        # "p smoothly" printed between the staves: both go.
        bar(1, sung("p", y=-128), sung("smoothly ,", y=-128)),
        # "poco a poco cresc.": a phrase, and the chain reaches "molto".
        bar(2, sung("molto", y=-120), sung("poco", y=-120), sung("a", y=-120), sung("poco", y=-120),
            sung("cresc.", y=-120)),
        # A sung "a" on the lyric line keeps its place next to a dynamic read lower down.
        bar(3, sung("went"), sung("a"), sung("p", y=-128), sung("sail", syllabic="begin")),
        # Ambiguous words with no direction near them are sung.
        bar(4, sung("Dolce"), sung("e"), sung("piano")),
    ]})

    cleaned, report = strip_staff_text(score)

    assert lyrics(cleaned) == ["went", "a", "sail", "Dolce", "e", "piano"]
    assert [d.reason for d in report.dropped if d.measure == "1"] == ["dynamic", "next to direction"]
    assert [d.reason for d in report.dropped if d.measure == "2"] == [
        "next to direction", "direction", "direction", "direction", "direction"]


def test_chain_follows_the_text_line_when_ocr_interleaves_two():
    # The alto's "p smoothly" merged into the soprano's lyric line.
    score = root({"P1": [
        bar(1, sung("Her"), sung("Jack,"), sung("p", y=-128), sung("he"), sung("smoothly ,", y=-128),
            sung("went")),
        # Two bars on, the same height is another text line.
        bar(2, sung("sail")), bar(3, sung("e", y=-128)),
    ]})

    cleaned, _ = strip_staff_text(score)

    assert lyrics(cleaned) == ["Her", "Jack,", "he", "went", "sail", "e"]


def test_a_tempo_goes_but_a_lone_tempo_is_sung():
    score = root({"P1": [
        bar(1, sung("a"), sung("tempo")),
        bar(2, sung("il"), sung("tempo"), sung("vola")),
    ]})

    cleaned, _ = strip_staff_text(score)

    assert lyrics(cleaned) == ["il", "tempo", "vola"]


def test_chain_needs_heights():
    # Without default-y there is no telling which text line a word is on.
    score = root({"P1": [measure(1, sung("p").replace(' default-y="-80"', "")
                                 + sung("dolce").replace(' default-y="-80"', ""))]})

    cleaned, _ = strip_staff_text(score)

    assert lyrics(cleaned) == ["dolce"]
