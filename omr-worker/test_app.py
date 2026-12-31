"""HTTP-layer tests for the OMR worker. Audiveris itself is never run:
`run_audiveris`'s subprocess is replaced by a fake executable script."""

from __future__ import annotations

import io
import os
import stat
import zipfile
from pathlib import Path

import pytest

os.environ.setdefault("ALLOW_NO_TOKEN", "1")  # so importing app.py's module-level app works

import app as worker  # noqa: E402
from pypdf import PdfReader, PdfWriter  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402

TOKEN = "s3cret-token"


def make_fake_audiveris(tmp_path: Path, body: str) -> Path:
    """A shell script standing in for Audiveris. `$OUT` is the -output dir,
    `$SRC` the input path; the args are also logged to args.txt."""
    script = tmp_path / "fake-audiveris"
    script.write_text(
        "#!/bin/sh\n"
        'echo "$@" > "' + str(tmp_path / "args.txt") + '"\n'
        'OUT=""; prev=""\n'
        'for a in "$@"; do [ "$prev" = "-output" ] && OUT="$a"; prev="$a"; SRC="$a"; done\n'
        'echo "INFO step LOAD"\n' + body + "\n"
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    return script


def make_settings(tmp_path: Path, bin_path: Path, **over) -> worker.Settings:
    tess = tmp_path / "tessdata"
    tess.mkdir(exist_ok=True)
    for lang in ("eng", "lat"):
        (tess / f"{lang}.traineddata").write_bytes(b"x")
    base = dict(
        token=TOKEN,
        audiveris_bin=str(bin_path),
        step_timeout_s=1800,
        job_timeout_s=10,
        max_upload_bytes=1024 * 1024,
        ocr_languages="eng",
        tessdata_dir=tess,
        lyric_reread=False,
    )
    base.update(over)
    return worker.Settings(**base)


def pdf_bytes(pages: int) -> bytes:
    w = PdfWriter()
    for i in range(pages):
        w.add_blank_page(width=100 + i, height=100)
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


OK_BODY = 'printf "MXLDATA:%s" "$(basename "$SRC")" > "$OUT/score.mxl"'


@pytest.fixture
def client_for(tmp_path):
    def build(body: str = OK_BODY, **over) -> TestClient:
        fake = make_fake_audiveris(tmp_path, body)
        return TestClient(worker.create_app(make_settings(tmp_path, fake, **over)))

    return build


def post(client: TestClient, data: bytes = b"%PDF-fake", name: str = "score.pdf", token=TOKEN, params=None):
    headers = {"X-Worker-Token": token} if token is not None else {}
    return client.post("/transcribe", files={"file": (name, data)}, headers=headers, params=params)


def test_healthz(client_for):
    r = client_for().get("/healthz")
    assert r.status_code == 200
    assert r.text == "ok"


def test_refuses_to_start_without_token():
    with pytest.raises(worker.ConfigError):
        worker.Settings.from_env({})
    assert worker.Settings.from_env({"ALLOW_NO_TOKEN": "1"}).token is None
    assert worker.Settings.from_env({"WORKER_TOKEN": "t"}).token == "t"


def test_lyric_reread_is_on_unless_turned_off():
    assert worker.Settings.from_env({"ALLOW_NO_TOKEN": "1"}).lyric_reread is True
    assert worker.Settings.from_env({"ALLOW_NO_TOKEN": "1", "LYRIC_REREAD": "0"}).lyric_reread is False


@pytest.mark.parametrize("token", [None, "", "wrong", TOKEN + "x"])
def test_rejects_bad_token(client_for, token):
    r = post(client_for(), token=token)
    assert r.status_code == 401


def test_no_token_mode_allows_anonymous(client_for):
    r = post(client_for(token=None), token=None)
    assert r.status_code == 200


def test_success_returns_mxl_and_passes_audiveris_flags(client_for, tmp_path):
    r = post(client_for())
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == worker.MXL_MEDIA_TYPE
    assert r.content == b"MXLDATA:input.pdf"
    assert r.headers["x-omr-movements"] == "1"
    args = (tmp_path / "args.txt").read_text()
    assert args.startswith("-batch -export ")
    assert "org.audiveris.omr.Main.sheetStepTimeOut=1800" in args
    assert "org.audiveris.omr.text.Language.defaultSpecification=eng" in args
    assert "org.audiveris.omr.text.TextLine.maxFontSize=8" in args


def test_temp_dir_is_cleaned_up(client_for, tmp_path):
    body = OK_BODY + '\necho "$OUT" > "' + str(tmp_path / "outdir.txt") + '"'
    assert post(client_for(body)).status_code == 200
    out_dir = Path((tmp_path / "outdir.txt").read_text().strip())
    assert not out_dir.parent.exists()


def test_page_param_sends_single_page_pdf(client_for, tmp_path):
    body = 'cp "$SRC" "' + str(tmp_path / "seen.pdf") + '"\n' + OK_BODY
    r = post(client_for(body), data=pdf_bytes(3), params={"page": 2})
    assert r.status_code == 200, r.text
    assert r.content == b"MXLDATA:page.pdf"
    seen = PdfReader(tmp_path / "seen.pdf")
    assert len(seen.pages) == 1
    assert float(seen.pages[0].mediabox.width) == 101  # page 2's marker width


@pytest.mark.parametrize("page", ["0", "-1", "abc", "4"])
def test_bad_page(client_for, page):
    r = post(client_for(), data=pdf_bytes(3), params={"page": page})
    assert r.status_code == 400
    assert "page" in r.json()["error"]


def test_page_on_image(client_for):
    c = client_for()
    assert post(c, name="scan.png", data=b"png", params={"page": 1}).status_code == 200
    assert post(c, name="scan.png", data=b"png", params={"page": 2}).status_code == 400


def test_lang_param(client_for, tmp_path):
    c = client_for()
    assert post(c, params={"lang": "eng+lat"}).status_code == 200
    assert "defaultSpecification=eng+lat" in (tmp_path / "args.txt").read_text()
    r = post(c, params={"lang": "eng+klingon"})
    assert r.status_code == 400
    assert "klingon" in r.json()["error"]
    assert post(c, params={"lang": "eng; rm -rf /"}).status_code == 400


def test_rejects_unsupported_type(client_for):
    r = post(client_for(), name="score.docx")
    assert r.status_code == 400


def test_missing_file_field(client_for):
    r = client_for().post("/transcribe", data={"x": "y"}, headers={"X-Worker-Token": TOKEN})
    assert r.status_code == 400


def test_upload_too_large(client_for):
    r = post(client_for(max_upload_bytes=1000), data=b"x" * 200_000)
    assert r.status_code == 413


def test_audiveris_failure_returns_log_tail(client_for):
    r = post(client_for('echo "SEVERE NullPointerException in RHYTHMS"; exit 3'))
    assert r.status_code == 422
    body = r.json()
    assert "exit 3" in body["error"]
    assert "NullPointerException" in body["log_tail"]


def test_success_without_output_is_an_error(client_for):
    r = post(client_for('echo "WARN sheet invalid"; exit 0'))
    assert r.status_code == 422
    assert "no MusicXML" in r.json()["error"]
    assert "sheet invalid" in r.json()["log_tail"]


def test_timeout_kills_audiveris(client_for):
    r = post(client_for("sleep 30", job_timeout_s=2))
    assert r.status_code == 504
    assert "LOAD" in r.json()["log_tail"]


def test_multiple_movements_come_back_zipped(client_for):
    body = 'echo a > "$OUT/score.mvt1.mxl"; echo b > "$OUT/score.mvt2.mxl"'
    r = post(client_for(body))
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/zip"
    assert r.headers["x-omr-movements"] == "2"
    names = zipfile.ZipFile(io.BytesIO(r.content)).namelist()
    assert names == ["score.mvt1.mxl", "score.mvt2.mxl"]


def test_missing_binary(tmp_path):
    settings = make_settings(tmp_path, tmp_path / "does-not-exist")
    r = post(TestClient(worker.create_app(settings)))
    assert r.status_code == 503


# ---- LSTM lyric re-read: Audiveris stops after TEXTS, the worker fixes the
# book's lyric text, Audiveris exports from the book. ----

SHEET_XML = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sheet><page><system><sig><inters>'
    '<lyric-line number="1" role="Lyrics" staff="1" id="10"><bounds x="100" y="40" w="200" h="20"/></lyric-line>'
    '<lyric-item kind="Syllable" value="lack" staff="1" id="11"><bounds x="100" y="40" w="40" h="20"/></lyric-item>'
    '<lyric-item kind="Syllable" value="went" staff="1" id="12"><bounds x="200" y="40" w="40" h="20"/></lyric-item>'
    "</inters><relations>"
    '<relation source="10" target="11"><containment/></relation>'
    '<relation source="10" target="12"><containment/></relation>'
    "</relations></sig></system></page></sheet>"
)
# Crop x is line x minus one line height (80): "Jack" at 20 sits on "lack".
TSV = (
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
    "5\t1\t1\t1\t1\t1\t20\t6\t40\t20\t95\tJack\n"
    "5\t1\t1\t1\t1\t2\t120\t6\t40\t20\t96\twent\n"
)


def make_book(path: Path) -> Path:
    from PIL import Image

    png = io.BytesIO()
    Image.new("L", (400, 100), 255).save(png, format="PNG")
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("book.xml", "<book/>")
        zf.writestr("sheet#1/BINARY.png", png.getvalue())
        zf.writestr("sheet#1/sheet#1.xml", SHEET_XML)
    return path


# Up to TEXTS: drop the book into the output dir. Export from a book: the
# "score" is the book itself, so a test can see what the worker wrote in it.
REREAD_BODY = (
    'echo "$@" >> "{calls}"\n'
    'case "$*" in *"-step TEXTS"*) cp "{book}" "$OUT/input.omr";;\n'
    '  *) cp "$SRC" "$OUT/score.mxl";; esac'
)


def make_fake_tesseract(tmp_path: Path, body: str) -> Path:
    script = tmp_path / "fake-tesseract"
    script.write_text("#!/bin/sh\n" + 'echo "$@" > "' + str(tmp_path / "tess-args.txt") + '"\n' + body + "\n")
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    return script


@pytest.fixture
def reread_client(client_for, tmp_path):
    def build(tesseract_body: str = "cat <<'EOF'\n" + TSV + "EOF") -> TestClient:
        body = REREAD_BODY.format(calls=tmp_path / "calls.txt", book=make_book(tmp_path / "book.omr"))
        return client_for(
            body, lyric_reread=True, tesseract_bin=str(make_fake_tesseract(tmp_path, tesseract_body))
        )

    return build


def book_values(content: bytes) -> list[str]:
    import lyric_reread

    xml = zipfile.ZipFile(io.BytesIO(content)).read("sheet#1/sheet#1.xml")
    return [item.value for line in lyric_reread.lyric_lines(xml) for item in line.items]


def test_reread_fixes_lyric_text_between_the_two_audiveris_runs(reread_client, tmp_path):
    r = post(reread_client())
    assert r.status_code == 200, r.text
    assert r.headers["x-omr-lyric-fixes"] == "1"
    assert book_values(r.content) == ["Jack", "went"]
    first, second = (tmp_path / "calls.txt").read_text().splitlines()
    assert first.startswith("-batch -step TEXTS ") and first.endswith("/input.pdf")
    assert "TextLine.maxFontSize=8" in first
    assert second.startswith("-batch -export ") and second.endswith("/input.omr")
    tess = (tmp_path / "tess-args.txt").read_text()
    assert "--oem 1 --psm 7 -l eng " in tess


def test_failed_reread_still_exports_audiveris_text(reread_client, tmp_path):
    r = post(reread_client('echo "Error opening data file" >&2; exit 1'))
    assert r.status_code == 200, r.text
    assert "x-omr-lyric-fixes" not in r.headers
    assert book_values(r.content) == ["lack", "went"]
    assert len((tmp_path / "calls.txt").read_text().splitlines()) == 2


def test_reread_skipped_without_tesseract(client_for, tmp_path):
    r = post(client_for(lyric_reread=True, tesseract_bin=str(tmp_path / "no-tesseract")))
    assert r.status_code == 200
    assert "x-omr-lyric-fixes" not in r.headers
    assert (tmp_path / "args.txt").read_text().startswith("-batch -export ")


# ---- Oversized input: Audiveris refuses images over 20 MP, so the worker
# scales anything over MAX_PIXELS down first. ----

SEEN_BODY = 'cp "$SRC" "{seen}"\n' + OK_BODY


def rendered_pixels(page) -> float:
    """What Audiveris renders a PDF page to at 300 dpi, in pixels."""
    return float(page.cropbox.width) * float(page.cropbox.height) * (300 / 72) ** 2


def test_oversized_pdf_page_is_scaled_under_the_cap(client_for, tmp_path):
    w = PdfWriter()
    w.add_blank_page(width=2976, height=4209)  # the Lacrymosa demo's page size
    w.add_blank_page(width=595, height=842)  # A4, already fits
    buf = io.BytesIO()
    w.write(buf)
    r = post(client_for(SEEN_BODY.format(seen=tmp_path / "seen.pdf")), data=buf.getvalue())
    assert r.status_code == 200, r.text
    assert r.content == b"MXLDATA:fitted.pdf"
    factor = float(r.headers["x-omr-downscaled"])
    assert 0.28 < factor < 0.29
    big, a4 = PdfReader(tmp_path / "seen.pdf").pages
    assert 17_000_000 < rendered_pixels(big) <= worker.MAX_PIXELS
    assert float(big.cropbox.width) / float(big.cropbox.height) == pytest.approx(2976 / 4209)
    assert (float(a4.mediabox.width), float(a4.mediabox.height)) == (595, 842)


def test_normal_pdf_is_sent_untouched(client_for, tmp_path):
    data = pdf_bytes(2)
    r = post(client_for(SEEN_BODY.format(seen=tmp_path / "seen.pdf")), data=data)
    assert r.status_code == 200, r.text
    assert r.content == b"MXLDATA:input.pdf"
    assert "x-omr-downscaled" not in r.headers
    assert (tmp_path / "seen.pdf").read_bytes() == data


def test_page_param_scales_an_oversized_page(client_for, tmp_path):
    w = PdfWriter()
    w.add_blank_page(width=595, height=842)
    w.add_blank_page(width=4209, height=2976)  # landscape, rotated too
    w.pages[1].rotate(90)
    buf = io.BytesIO()
    w.write(buf)
    c = client_for(SEEN_BODY.format(seen=tmp_path / "seen.pdf"))
    r = post(c, data=buf.getvalue(), params={"page": 2})
    assert r.status_code == 200, r.text
    assert r.content == b"MXLDATA:fitted.pdf"
    assert "x-omr-downscaled" in r.headers
    (page,) = PdfReader(tmp_path / "seen.pdf").pages
    assert page.rotation == 90
    assert rendered_pixels(page) <= worker.MAX_PIXELS
    # Page 1 fits: it goes through as extracted, with no header.
    r = post(c, data=buf.getvalue(), params={"page": 1})
    assert r.content == b"MXLDATA:page.pdf"
    assert "x-omr-downscaled" not in r.headers


def test_oversized_image_is_downscaled(client_for, tmp_path):
    from PIL import Image

    png = io.BytesIO()
    Image.new("L", (5000, 7000), 255).save(png, format="PNG")  # 35 MP
    r = post(
        client_for(SEEN_BODY.format(seen=tmp_path / "seen.png"), max_upload_bytes=10 * 1024 * 1024),
        data=png.getvalue(),
        name="scan.png",
    )
    assert r.status_code == 200, r.text
    assert r.content == b"MXLDATA:fitted.png"
    assert float(r.headers["x-omr-downscaled"]) == pytest.approx(0.717, abs=0.001)
    with Image.open(tmp_path / "seen.png") as seen:
        assert seen.width * seen.height <= worker.MAX_PIXELS
        assert seen.width / seen.height == pytest.approx(5000 / 7000, abs=0.001)
        assert seen.mode == "L"


def test_small_image_is_sent_untouched(client_for, tmp_path):
    from PIL import Image

    png = io.BytesIO()
    Image.new("1", (2480, 3508), 1).save(png, format="PNG")
    r = post(client_for(SEEN_BODY.format(seen=tmp_path / "seen.png")), data=png.getvalue(), name="scan.png")
    assert r.status_code == 200, r.text
    assert r.content == b"MXLDATA:input.png"
    assert "x-omr-downscaled" not in r.headers
    assert (tmp_path / "seen.png").read_bytes() == png.getvalue()
