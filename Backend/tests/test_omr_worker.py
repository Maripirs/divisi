"""Remote Audiveris via the Cloud Run worker (`app/omr/worker.py`), with
the worker's HTTP mocked by `httpx.MockTransport`: success, the zip of
movements, error mapping (401, 504), the one retry (503, connection
error), and a whole multi-page job sent page by page with per-page
progress. Tiny made-up files only, no Audiveris install needed.
"""

from __future__ import annotations

import io
import zipfile

import httpx
import pymupdf
import pytest

from app.core.config import get_settings
from app.omr import worker
from app.omr.audiveris import OmrEngineError, OmrRunAborted, run_audiveris

WORKER_URL = "https://omr-worker.example.test"
MXL_TYPE = "application/vnd.recordare.musicxml"

_MUSICXML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>{step}</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>
"""


def _mxl(step: str = "C") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "META-INF/container.xml",
            '<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>',
        )
        zf.writestr("score.xml", _MUSICXML.format(step=step))
    return buf.getvalue()


def _pdf(path, pages: int):
    doc = pymupdf.open()
    for _ in range(pages):
        doc.new_page()
    doc.save(str(path))
    doc.close()
    return path


@pytest.fixture()
def worker_settings(monkeypatch, tmp_path):
    settings = get_settings()
    monkeypatch.setattr(settings, "omr_worker_url", WORKER_URL)
    monkeypatch.setattr(settings, "omr_worker_token", "s3cret")
    monkeypatch.setattr(settings, "omr_worker_retry_delay_seconds", 0)
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))
    return settings


def _mock_worker(monkeypatch, handler):
    """Route the worker client through `handler`; returns the list of
    requests it saw."""
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request, len(seen))

    monkeypatch.setattr(
        worker, "_make_client", lambda timeout: httpx.Client(transport=httpx.MockTransport(record))
    )
    return seen


def _json_error(status: int, error: str, tail: str = "") -> httpx.Response:
    body = {"error": error}
    if tail:
        body["log_tail"] = tail
    return httpx.Response(status, json=body)


def test_success_saves_the_mxl_and_sends_the_token(worker_settings, monkeypatch, tmp_path):
    seen = _mock_worker(monkeypatch, lambda req, n: httpx.Response(200, content=_mxl(), headers={"content-type": MXL_TYPE}))
    page = _pdf(tmp_path / "page-01.pdf", 1)
    out = tmp_path / "out"

    result = run_audiveris(page, out)

    assert result == out / "page-01.mxl"
    assert zipfile.is_zipfile(result)
    assert len(seen) == 1
    assert str(seen[0].url) == f"{WORKER_URL}/transcribe"
    assert seen[0].headers["x-worker-token"] == "s3cret"
    assert b'filename="page-01.pdf"' in seen[0].content
    assert (out / "audiveris.log").is_file()


def test_run_audiveris_uses_the_worker_even_without_a_local_binary(worker_settings, monkeypatch, tmp_path):
    monkeypatch.setattr("shutil.which", lambda name: None)
    _mock_worker(monkeypatch, lambda req, n: httpx.Response(200, content=_mxl(), headers={"content-type": MXL_TYPE}))

    assert run_audiveris(_pdf(tmp_path / "one.pdf", 1), tmp_path / "out").suffix == ".mxl"


def test_zip_of_movements_saves_all_and_returns_the_first(worker_settings, monkeypatch, tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("book.mvt2.mxl", _mxl("D"))
        zf.writestr("book.mvt1.mxl", _mxl("C"))
        zf.writestr("notes.txt", "ignored")
    _mock_worker(
        monkeypatch,
        lambda req, n: httpx.Response(
            200, content=buf.getvalue(), headers={"content-type": "application/zip", "x-omr-movements": "2"}
        ),
    )
    out = tmp_path / "out"

    result = run_audiveris(_pdf(tmp_path / "book.pdf", 1), out)

    assert result == out / "book.mvt1.mxl"
    assert sorted(p.name for p in out.glob("*.mxl")) == ["book.mvt1.mxl", "book.mvt2.mxl"]
    assert not (out / "notes.txt").exists()


def test_401_aborts_the_run_with_the_worker_message(worker_settings, monkeypatch, tmp_path):
    _mock_worker(monkeypatch, lambda req, n: _json_error(401, "missing or bad X-Worker-Token"))

    with pytest.raises(OmrRunAborted, match="401: missing or bad X-Worker-Token"):
        run_audiveris(_pdf(tmp_path / "p.pdf", 1), tmp_path / "out")


def test_504_is_a_page_error_carrying_the_log_tail(worker_settings, monkeypatch, tmp_path):
    seen = _mock_worker(
        monkeypatch, lambda req, n: _json_error(504, "Audiveris exceeded 3300 s", "INFO step HEADS ...")
    )
    out = tmp_path / "out"

    with pytest.raises(OmrEngineError) as excinfo:
        run_audiveris(_pdf(tmp_path / "p.pdf", 1), out)

    assert not isinstance(excinfo.value, OmrRunAborted)
    assert "504: Audiveris exceeded 3300 s" in str(excinfo.value)
    assert "INFO step HEADS" in str(excinfo.value)
    assert "INFO step HEADS" in (out / "audiveris.log").read_text()
    assert len(seen) == 1  # not retried


def test_503_busy_is_retried_once_then_succeeds(worker_settings, monkeypatch, tmp_path):
    def handler(req, n):
        if n == 1:
            return _json_error(503, "worker busy, one transcription at a time")
        return httpx.Response(200, content=_mxl(), headers={"content-type": MXL_TYPE})

    seen = _mock_worker(monkeypatch, handler)

    assert run_audiveris(_pdf(tmp_path / "p.pdf", 1), tmp_path / "out").is_file()
    assert len(seen) == 2


def test_503_twice_is_a_page_error(worker_settings, monkeypatch, tmp_path):
    seen = _mock_worker(monkeypatch, lambda req, n: _json_error(503, "worker busy"))

    with pytest.raises(OmrEngineError, match="503: worker busy") as excinfo:
        run_audiveris(_pdf(tmp_path / "p.pdf", 1), tmp_path / "out")
    assert not isinstance(excinfo.value, OmrRunAborted)
    assert len(seen) == 2


def test_connection_error_is_retried_once(worker_settings, monkeypatch, tmp_path):
    def handler(req, n):
        if n == 1:
            raise httpx.ConnectError("connection refused", request=req)
        return httpx.Response(200, content=_mxl(), headers={"content-type": MXL_TYPE})

    seen = _mock_worker(monkeypatch, handler)

    assert run_audiveris(_pdf(tmp_path / "p.pdf", 1), tmp_path / "out").is_file()
    assert len(seen) == 2


def test_unreachable_worker_aborts_the_run(worker_settings, monkeypatch, tmp_path):
    def handler(req, n):
        raise httpx.ConnectError("connection refused", request=req)

    seen = _mock_worker(monkeypatch, handler)

    with pytest.raises(OmrRunAborted, match="unreachable"):
        run_audiveris(_pdf(tmp_path / "p.pdf", 1), tmp_path / "out")
    assert len(seen) == 2


def test_upload_over_the_cap_fails_without_a_request(worker_settings, monkeypatch, tmp_path):
    monkeypatch.setattr(worker_settings, "omr_worker_max_upload_mb", 0.0001)  # ~100 bytes
    seen = _mock_worker(monkeypatch, lambda req, n: httpx.Response(200, content=_mxl()))

    with pytest.raises(OmrEngineError, match="upload limit"):
        run_audiveris(_pdf(tmp_path / "p.pdf", 1), tmp_path / "out")
    assert seen == []


# --- whole job through the API ------------------------------------------


def _register_and_login(client, email, password="hunter22"):
    client.post("/auth/register", json={"email": email, "name": "Name", "password": password})
    token = client.post("/auth/login", json={"email": email, "password": password}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_multipage_job_goes_page_by_page_with_progress(client, worker_settings, monkeypatch, tmp_path, db_sessionmaker):
    from app.db.models import OmrJob

    # Paged mode is forced by the worker even with the local paged switch off.
    monkeypatch.setattr(worker_settings, "omr_paged_multipage", False)
    headers = _register_and_login(client, "remote-omr@example.com")
    progress: list[tuple[int | None, int | None]] = []

    def handler(req, n):
        # What a client polling GET /omr/jobs/{id} would see right now.
        db = db_sessionmaker()
        try:
            job = db.query(OmrJob).one()
            progress.append((job.pages_done, job.pages_total))
        finally:
            db.close()
        assert b"/Count 1" in req.content  # a one-page PDF, not the book
        return httpx.Response(200, content=_mxl("CDE"[n - 1]), headers={"content-type": MXL_TYPE})

    seen = _mock_worker(monkeypatch, handler)
    book = _pdf(tmp_path / "book.pdf", 3).read_bytes()

    created = client.post(
        "/omr/jobs", files={"file": ("book.pdf", io.BytesIO(book), "application/pdf")}, headers=headers
    )
    assert created.status_code == 201

    assert len(seen) == 3
    assert progress == [(0, 3), (1, 3), (2, 3)]
    job = client.get(f"/omr/jobs/{created.json()['id']}", headers=headers).json()
    assert job["status"] == "done", job["error_message"]
    assert job["paged"] is True
    assert (job["pages_done"], job["pages_total"]) == (3, 3)
    assert job["musicxml_url"] and job["report_url"]
    report = client.get(job["report_url"], headers=headers).json()
    assert (report["total"], report["ok"], report["failed_pages"]) == (3, 3, [])


def test_bad_token_fails_the_job_after_one_page(client, worker_settings, monkeypatch, tmp_path):
    headers = _register_and_login(client, "remote-omr-401@example.com")
    seen = _mock_worker(monkeypatch, lambda req, n: _json_error(401, "missing or bad X-Worker-Token"))
    book = _pdf(tmp_path / "book.pdf", 3).read_bytes()

    created = client.post(
        "/omr/jobs", files={"file": ("book.pdf", io.BytesIO(book), "application/pdf")}, headers=headers
    )

    assert len(seen) == 1  # aborted, not tried on pages 2 and 3
    job = client.get(f"/omr/jobs/{created.json()['id']}", headers=headers).json()
    assert job["status"] == "failed"
    assert "401" in job["error_message"] and "OMR_WORKER_TOKEN" in job["error_message"]
