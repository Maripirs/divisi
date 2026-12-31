"""The monthly OMR worker page cap (`app/omr/quota.py`): what the worker
client writes to the `omr_worker_usage` ledger, how pages are counted from
it (plus what jobs in flight reserve), and where it refuses (job creation,
the quota check, page rerun, and the runner's per-page check). Made-up
rows, tiny generated PDFs and a mocked worker only."""

import io
import logging
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pymupdf
import pytest

from app.api.routes import omr as omr_routes
from app.core.config import get_settings
from app.db import session as db_session_module
from app.db.models import OmrJob, OmrJobStatus, OmrWorkerUsage
from app.jobs import omr_jobs
from app.omr import paged, quota
from app.omr.paged import PageResult
from app.omr.quota import LIMIT_MESSAGE, month_start, pages_used, record_sent, usage_context
from app.omr.worker import run_audiveris_remote
from app.storage.files import save_file
from tests.test_omr_api import _fake_run_omr_paged, _register_and_login, _start_paged_job, _upload_pdf_track
from tests.test_omr_worker import MXL_TYPE, _json_error, _mock_worker, _mxl

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)


def _pdf(pages: int) -> bytes:
    doc = pymupdf.open()
    for _ in range(pages):
        doc.new_page()
    data = doc.tobytes()
    doc.close()
    return data


def _seed(db, *, status=OmrJobStatus.done, pages_done=None, pages_total=None, updated_at=None):
    job = OmrJob(
        user_id="someone",
        status=status,
        source_file_path="scan.pdf",
        pages_done=pages_done,
        pages_total=pages_total,
        updated_at=updated_at or datetime.now(timezone.utc),
    )
    db.add(job)
    db.commit()
    return job


def _sent(db, pages=1, *, job_id=None, kind="page", sent_at=None):
    db.add(OmrWorkerUsage(job_id=job_id, kind=kind, pages=pages, sent_at=sent_at or datetime.now(timezone.utc)))
    db.commit()


def _ledger(db) -> list[tuple[str | None, str, int]]:
    db.expire_all()
    return [(u.job_id, u.kind, u.pages) for u in db.query(OmrWorkerUsage).order_by(OmrWorkerUsage.sent_at)]


@pytest.fixture()
def worker(monkeypatch, tmp_path, db_sessionmaker):
    """The cap only applies with the worker configured. The ledger writes
    land in the test DB."""
    settings = get_settings()
    monkeypatch.setattr(settings, "omr_worker_url", "https://omr-worker.test")
    monkeypatch.setattr(settings, "omr_worker_retry_delay_seconds", 0)
    monkeypatch.setattr(settings, "omr_monthly_page_limit", 10)
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))
    monkeypatch.setattr(db_session_module, "SessionLocal", db_sessionmaker)
    return settings


@pytest.fixture()
def no_runner(monkeypatch):
    """Admitted jobs stay pending: these tests are about admission."""
    monkeypatch.setattr(omr_routes, "run_omr_job", lambda job_id: None)


def _ok(req, n):
    return httpx.Response(200, content=_mxl(), headers={"content-type": MXL_TYPE})


def _post_pdf(client, headers, pages, piece_id=None):
    return client.post(
        "/omr/jobs",
        files={"file": ("book.pdf", io.BytesIO(_pdf(pages)), "application/pdf")},
        data={"piece_id": piece_id} if piece_id else None,
        headers=headers,
    )


# --- what the worker client records ------------------------------------------


def _send_one(tmp_path):
    page = tmp_path / "page.pdf"
    page.write_bytes(_pdf(1))
    return run_audiveris_remote(page, tmp_path / "out")


def test_an_answered_request_is_recorded_under_its_sender(db_session, worker, monkeypatch, tmp_path):
    _mock_worker(monkeypatch, _ok)
    with usage_context("job-1", "page"):
        _send_one(tmp_path)
    _send_one(tmp_path)
    assert _ledger(db_session) == [("job-1", "page", 1), (None, "other", 1)]


def test_a_request_audiveris_failed_on_is_recorded(db_session, worker, monkeypatch, tmp_path):
    _mock_worker(monkeypatch, lambda req, n: _json_error(422, "Audiveris failed (exit 1)"))
    with pytest.raises(Exception, match="422"):
        _send_one(tmp_path)
    assert _ledger(db_session) == [(None, "other", 1)]


def test_a_busy_worker_costs_nothing_and_the_retry_counts_once(db_session, worker, monkeypatch, tmp_path):
    _mock_worker(monkeypatch, lambda req, n: _json_error(503, "worker busy") if n == 1 else _ok(req, n))
    _send_one(tmp_path)
    assert _ledger(db_session) == [(None, "other", 1)]


def test_refused_or_unreached_requests_are_not_recorded(db_session, worker, monkeypatch, tmp_path):
    _mock_worker(monkeypatch, lambda req, n: _json_error(401, "missing or bad X-Worker-Token"))
    with pytest.raises(Exception, match="401"):
        _send_one(tmp_path)

    def unreachable(req, n):
        raise httpx.ConnectError("connection refused", request=req)

    _mock_worker(monkeypatch, unreachable)
    with pytest.raises(Exception, match="unreachable"):
        _send_one(tmp_path)
    assert _ledger(db_session) == []


def test_a_request_that_timed_out_is_recorded(db_session, worker, monkeypatch, tmp_path):
    def slow(req, n):
        raise httpx.ReadTimeout("no answer", request=req)

    _mock_worker(monkeypatch, slow)
    with pytest.raises(Exception, match="did not answer"):
        _send_one(tmp_path)
    assert _ledger(db_session) == [(None, "other", 1)]


def test_a_ledger_failure_is_logged_not_raised(worker, monkeypatch, caplog):
    def boom():
        raise RuntimeError("database is down")

    monkeypatch.setattr(quota, "db_session_module", types.SimpleNamespace(SessionLocal=boom))
    with caplog.at_level(logging.ERROR, logger="app.omr.quota"):
        record_sent(1)
    assert "could not record 1 OMR worker page" in caplog.text


# --- counting ------------------------------------------------------------


def test_month_start_is_midnight_utc_on_the_first():
    assert month_start(NOW) == datetime(2026, 12, 1, tzinfo=timezone.utc)
    late_local = datetime(2027, 1, 1, 0, 30, tzinfo=timezone(timedelta(hours=2)))
    assert month_start(late_local) == datetime(2026, 12, 1, tzinfo=timezone.utc)


def test_pages_used_is_the_ledger_plus_what_jobs_in_flight_still_hold(db_session):
    _sent(db_session, 4, sent_at=NOW)  # whatever sent them, done or failed
    _sent(db_session, 2, kind="rerun", sent_at=NOW)
    running = _seed(db_session, status=OmrJobStatus.running, pages_done=1, pages_total=5, updated_at=NOW)
    # Page 2's request is in the ledger while it reads: it leaves the
    # reservation at once, so it isn't counted twice.
    _sent(db_session, job_id=running.id, sent_at=NOW)
    _sent(db_session, job_id=running.id, sent_at=NOW)
    _seed(db_session, status=OmrJobStatus.pending, pages_total=3, updated_at=NOW)  # paged, waiting
    _seed(db_session, status=OmrJobStatus.pending, updated_at=NOW)  # single page, waiting

    assert pages_used(db_session, now=NOW, reserve=False) == 8
    # Reserved: the running job's other 3 pages, 3 and 1 for the pending ones.
    assert pages_used(db_session, now=NOW) == 8 + 3 + 3 + 1


def test_a_stuck_job_stops_reserving(db_session):
    _seed(db_session, status=OmrJobStatus.running, pages_done=0, pages_total=6, updated_at=NOW - timedelta(hours=4))
    assert pages_used(db_session, now=NOW) == 0


def test_pages_used_starts_over_each_month(db_session):
    _sent(db_session, 7, sent_at=datetime(2026, 11, 30, 23, 59, 59, tzinfo=timezone.utc))
    _sent(db_session, 2, sent_at=datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc))
    assert pages_used(db_session, now=NOW) == 2
    assert pages_used(db_session, now=datetime(2026, 11, 30, 23, 59, 59, 500000, tzinfo=timezone.utc)) == 7
    assert pages_used(db_session, now=datetime(2027, 1, 1, 0, 0, tzinfo=timezone.utc)) == 0


# --- job creation ----------------------------------------------------------


def test_job_under_the_limit_is_admitted(client, db_session, worker, no_runner):
    headers = _register_and_login(client, "quota-ok@example.com")
    _sent(db_session, 7)
    assert _post_pdf(client, headers, 3).status_code == 201


def test_job_over_the_limit_is_refused_and_leaves_no_job(client, db_session, worker, no_runner):
    headers = _register_and_login(client, "quota-over@example.com")
    _sent(db_session, 8)

    response = _post_pdf(client, headers, 3)
    assert response.status_code == 429
    assert response.json()["detail"] == LIMIT_MESSAGE
    assert db_session.query(OmrJob).count() == 0


def test_a_job_in_flight_holds_its_remaining_pages(client, db_session, worker, no_runner):
    headers = _register_and_login(client, "quota-inflight@example.com")
    job = _seed(db_session, status=OmrJobStatus.running, pages_done=1, pages_total=9)
    _sent(db_session, job_id=job.id)
    assert _post_pdf(client, headers, 2).status_code == 429
    assert _post_pdf(client, headers, 1).status_code == 201


def test_a_waiting_job_holds_all_its_pages(client, db_session, worker, no_runner):
    # Two starts in a row: the first is still pending, but its 6 pages
    # are already promised.
    headers = _register_and_login(client, "quota-pending@example.com")
    assert _post_pdf(client, headers, 6).status_code == 201
    assert _post_pdf(client, headers, 5).status_code == 429


def test_last_months_pages_do_not_count(client, db_session, worker, no_runner):
    headers = _register_and_login(client, "quota-reset@example.com")
    _sent(db_session, 10, sent_at=month_start() - timedelta(seconds=1))
    assert _post_pdf(client, headers, 10).status_code == 201


def test_limit_zero_pauses_score_reading(client, worker, no_runner, monkeypatch):
    monkeypatch.setattr(worker, "omr_monthly_page_limit", 0)
    headers = _register_and_login(client, "quota-zero@example.com")
    assert _post_pdf(client, headers, 1).status_code == 429


def test_no_cap_without_the_worker(client, db_session, worker, no_runner, monkeypatch):
    monkeypatch.setattr(worker, "omr_worker_url", None)
    monkeypatch.setattr(worker, "omr_monthly_page_limit", 0)
    headers = _register_and_login(client, "quota-local@example.com")
    _sent(db_session, 50)
    assert _post_pdf(client, headers, 5).status_code == 201


def test_page_count_of_a_non_pdf_is_one():
    assert quota.page_count_of(_pdf(4)) == 4
    assert quota.page_count_of(b"\x89PNG not a pdf") == 1
    assert quota.page_count_of(b"%PDF-1.4 truncated") == 1


# --- quota check (before "New piece from PDF" creates the piece) -----------


def _check(client, headers, pages):
    return client.post(
        "/omr/quota/check",
        files={"file": ("book.pdf", io.BytesIO(_pdf(pages)), "application/pdf")},
        headers=headers,
    )


def test_quota_check_counts_the_upload_and_saves_nothing(client, db_session, worker):
    headers = _register_and_login(client, "quota-check@example.com")
    _sent(db_session, 4)
    response = _check(client, headers, 3)
    assert response.status_code == 200
    assert response.json() == {"pages": 3, "used": 4, "limit": 10, "remaining": 6}
    assert db_session.query(OmrJob).count() == 0

    refused = _check(client, headers, 7)
    assert refused.status_code == 429
    assert refused.json()["detail"] == LIMIT_MESSAGE


def test_quota_check_without_the_worker_has_no_limit(client, worker, monkeypatch):
    monkeypatch.setattr(worker, "omr_worker_url", None)
    headers = _register_and_login(client, "quota-check-local@example.com")
    assert _check(client, headers, 50).json() == {"pages": 50, "used": 0, "limit": None, "remaining": None}


# --- page rerun ------------------------------------------------------------


def test_page_rerun_is_refused_at_the_limit(client, db_session, monkeypatch, worker):
    # Run the job with the worker off (the fake paged run sends nothing),
    # then turn it on with the month's pages used up.
    monkeypatch.setattr(worker, "omr_worker_url", None)
    headers = _register_and_login(client, "quota-rerun@example.com")
    _fake_run_omr_paged(monkeypatch)
    job_id = _start_paged_job(client, headers)["id"]

    monkeypatch.setattr(worker, "omr_worker_url", "https://omr-worker.test")
    _sent(db_session, 10)
    monkeypatch.setattr(omr_routes, "rerun_page", lambda *a, **k: pytest.fail("rerun sent a page past the cap"))

    response = client.post(f"/omr/jobs/{job_id}/pages/2/rerun", headers=headers)
    assert response.status_code == 429
    assert response.json()["detail"] == LIMIT_MESSAGE


# --- mid-run safety net ----------------------------------------------------


def test_runner_stops_sending_pages_at_the_limit(client, db_session, worker, monkeypatch):
    # Admitted, but another job has since sent a page: 1 + 3 > 3, so the
    # third page is never sent and the job fails with the limit message.
    monkeypatch.setattr(worker, "omr_monthly_page_limit", 3)
    _sent(db_session)
    job = OmrJob(user_id="someone", status=OmrJobStatus.pending, source_file_path=save_file(_pdf(3), suffix=".pdf"))
    db_session.add(job)
    db_session.commit()

    sent: list[int] = []

    def fake_transcribe(page, page_pdf, page_dir, engine):
        sent.append(page)
        record_sent(1)  # what the worker client does for a page it ran
        return PageResult(page=page, ok=False, error="made-up page failure")

    monkeypatch.setattr(paged, "_transcribe_page", fake_transcribe)

    omr_jobs.run_omr_job(job.id)

    db_session.refresh(job)
    assert sent == [1, 2]
    assert job.status == OmrJobStatus.failed
    assert job.error_message == LIMIT_MESSAGE
    assert job.pages_done == 2


def test_frontend_matches_the_limit_message():
    """The track card translates a job stopped by the cap by matching this
    exact text (`MONTHLY_LIMIT_ERROR`)."""
    job_state = Path(__file__).resolve().parents[2] / "Frontend" / "src" / "lib" / "omr" / "jobState.ts"
    if not job_state.is_file():
        pytest.skip("Frontend checkout not present")
    assert f"'{LIMIT_MESSAGE}'" in job_state.read_text(encoding="utf-8")


# --- whole jobs through the mocked worker -----------------------------------


def test_deleting_the_piece_does_not_give_its_pages_back(client, db_session, worker, monkeypatch):
    headers = _register_and_login(client, "quota-delete@example.com")
    _mock_worker(monkeypatch, _ok)
    piece_id, _ = _upload_pdf_track(client, headers, "Deleted Later")
    job_id = _post_pdf(client, headers, 3, piece_id=piece_id).json()["id"]
    assert _ledger(db_session) == [(job_id, "page", 1)] * 3

    assert client.delete(f"/library/pieces/{piece_id}", headers=headers).status_code == 204
    assert db_session.query(OmrJob).count() == 0
    assert pages_used(db_session) == 3
    assert _post_pdf(client, headers, 8).status_code == 429


def test_a_failed_jobs_pages_are_counted(client, db_session, worker, monkeypatch):
    headers = _register_and_login(client, "quota-failed@example.com")
    _mock_worker(monkeypatch, lambda req, n: _json_error(422, "Audiveris failed (exit 1)"))
    job_id = _post_pdf(client, headers, 1).json()["id"]

    assert client.get(f"/omr/jobs/{job_id}", headers=headers).json()["status"] == "failed"
    assert _ledger(db_session) == [(job_id, "single", 1)]
    assert pages_used(db_session) == 1


def test_a_page_rerun_is_counted(client, db_session, worker, monkeypatch):
    headers = _register_and_login(client, "quota-rerun-count@example.com")
    _mock_worker(monkeypatch, _ok)
    job_id = _post_pdf(client, headers, 2).json()["id"]
    assert client.get(f"/omr/jobs/{job_id}", headers=headers).json()["status"] == "done"

    assert client.post(f"/omr/jobs/{job_id}/pages/2/rerun", headers=headers).status_code == 200
    assert _ledger(db_session) == [(job_id, "page", 1), (job_id, "page", 1), (job_id, "rerun", 1)]
    assert pages_used(db_session) == 3


def test_a_ledger_failure_does_not_break_the_job(client, db_session, worker, monkeypatch, caplog):
    headers = _register_and_login(client, "quota-ledger-down@example.com")
    _mock_worker(monkeypatch, _ok)

    def boom():
        raise RuntimeError("database is down")

    monkeypatch.setattr(quota, "db_session_module", types.SimpleNamespace(SessionLocal=boom))
    with caplog.at_level(logging.ERROR, logger="app.omr.quota"):
        job_id = _post_pdf(client, headers, 2).json()["id"]

    job = client.get(f"/omr/jobs/{job_id}", headers=headers).json()
    assert job["status"] == "done", job["error_message"]
    assert caplog.text.count("could not record") == 2
    assert _ledger(db_session) == []
