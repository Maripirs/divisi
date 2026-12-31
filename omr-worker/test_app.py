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
