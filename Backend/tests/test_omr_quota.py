"""The monthly OMR worker page cap (`app/omr/quota.py`): how pages are
counted from `omr_jobs` rows, and where it refuses (job creation, page
rerun, and the runner's per-page check). Made-up rows and tiny generated
PDFs only."""

import io
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pymupdf
import pytest

from app.api.routes import omr as omr_routes
from app.core.config import get_settings
from app.db.models import OmrJob, OmrJobStatus
from app.jobs import omr_jobs
from app.omr import paged
from app.omr.paged import PageResult
from app.omr.quota import LIMIT_MESSAGE, month_start, pages_used
from app.storage.files import save_file
from tests.test_omr_api import _fake_run_omr_paged, _register_and_login, _start_paged_job

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)


def _pdf(pages: int) -> bytes:
    doc = pymupdf.open()
    for _ in range(pages):
        doc.new_page()
    data = doc.tobytes()
    doc.close()
    return data


def _seed(db, *, status=OmrJobStatus.done, pages_done=None, pages_total=None, created_at=None):
    job = OmrJob(
        user_id="someone",
        status=status,
        source_file_path="scan.pdf",
        pages_done=pages_done,
        pages_total=pages_total,
        created_at=created_at or datetime.now(timezone.utc),
    )
    db.add(job)
    db.commit()
    return job


@pytest.fixture()
def worker(monkeypatch, tmp_path):
    """The cap only applies with the worker configured."""
    settings = get_settings()
    monkeypatch.setattr(settings, "omr_worker_url", "https://omr-worker.test")
    monkeypatch.setattr(settings, "omr_monthly_page_limit", 10)
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "storage"))
    return settings


@pytest.fixture()
def no_runner(monkeypatch):
    """Admitted jobs stay pending: these tests are about admission."""
    monkeypatch.setattr(omr_routes, "run_omr_job", lambda job_id: None)


def _post_pdf(client, headers, pages):
    return client.post(
        "/omr/jobs",
        files={"file": ("book.pdf", io.BytesIO(_pdf(pages)), "application/pdf")},
        headers=headers,
    )


# --- counting ------------------------------------------------------------


def test_month_start_is_midnight_utc_on_the_first():
    assert month_start(NOW) == datetime(2026, 12, 1, tzinfo=timezone.utc)
    late_local = datetime(2027, 1, 1, 0, 30, tzinfo=timezone(timedelta(hours=2)))
    assert month_start(late_local) == datetime(2026, 12, 1, tzinfo=timezone.utc)


def test_pages_used_counts_attempts_and_reserves_jobs_in_flight(db_session):
    _seed(db_session, pages_done=4, pages_total=4, created_at=NOW)  # paged, done
    _seed(db_session, status=OmrJobStatus.failed, pages_done=2, pages_total=6, created_at=NOW)  # stopped at 2
    _seed(db_session, created_at=NOW)  # single page, done
    _seed(db_session, status=OmrJobStatus.failed, created_at=NOW)  # single page, failed
    _seed(db_session, status=OmrJobStatus.running, pages_done=1, pages_total=5, created_at=NOW)
    _seed(db_session, status=OmrJobStatus.pending, created_at=NOW)

    # Sent: 4 + 2 + 1 + 1 + 1 + 0. Reserved adds the running job's other
    # 4 pages and the pending job's (at least) one.
    assert pages_used(db_session, now=NOW, reserve=False) == 9
    assert pages_used(db_session, now=NOW) == 14


def test_pages_used_starts_over_each_month(db_session):
    _seed(db_session, pages_done=7, pages_total=7, created_at=datetime(2026, 11, 30, 23, 59, tzinfo=timezone.utc))
    _seed(db_session, pages_done=2, pages_total=2, created_at=datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc))
    assert pages_used(db_session, now=NOW) == 2
    assert pages_used(db_session, now=datetime(2026, 11, 30, 23, 59, 30, tzinfo=timezone.utc)) == 7


# --- job creation ----------------------------------------------------------


def test_job_under_the_limit_is_admitted(client, db_session, worker, no_runner):
    headers = _register_and_login(client, "quota-ok@example.com")
    _seed(db_session, pages_done=7, pages_total=7)
    assert _post_pdf(client, headers, 3).status_code == 201


def test_job_over_the_limit_is_refused_and_leaves_no_job(client, db_session, worker, no_runner):
    headers = _register_and_login(client, "quota-over@example.com")
    _seed(db_session, pages_done=8, pages_total=8)

    response = _post_pdf(client, headers, 3)
    assert response.status_code == 429
    assert response.json()["detail"] == LIMIT_MESSAGE
    assert db_session.query(OmrJob).count() == 1


def test_a_job_in_flight_holds_its_remaining_pages(client, db_session, worker, no_runner):
    headers = _register_and_login(client, "quota-inflight@example.com")
    _seed(db_session, status=OmrJobStatus.running, pages_done=1, pages_total=9)
    assert _post_pdf(client, headers, 2).status_code == 429
    assert _post_pdf(client, headers, 1).status_code == 201


def test_last_months_pages_do_not_count(client, db_session, worker, no_runner):
    headers = _register_and_login(client, "quota-reset@example.com")
    last_month = month_start() - timedelta(seconds=1)
    _seed(db_session, pages_done=10, pages_total=10, created_at=last_month)
    assert _post_pdf(client, headers, 10).status_code == 201


def test_limit_zero_pauses_score_reading(client, worker, no_runner, monkeypatch):
    monkeypatch.setattr(worker, "omr_monthly_page_limit", 0)
    headers = _register_and_login(client, "quota-zero@example.com")
    assert _post_pdf(client, headers, 1).status_code == 429


def test_no_cap_without_the_worker(client, db_session, worker, no_runner, monkeypatch):
    monkeypatch.setattr(worker, "omr_worker_url", None)
    monkeypatch.setattr(worker, "omr_monthly_page_limit", 0)
    headers = _register_and_login(client, "quota-local@example.com")
    _seed(db_session, pages_done=50, pages_total=50)
    assert _post_pdf(client, headers, 5).status_code == 201


def test_page_count_of_a_non_pdf_is_one():
    assert omr_jobs.page_count_of(_pdf(4)) == 4
    assert omr_jobs.page_count_of(b"\x89PNG not a pdf") == 1
    assert omr_jobs.page_count_of(b"%PDF-1.4 truncated") == 1


# --- page rerun ------------------------------------------------------------


def test_page_rerun_is_refused_at_the_limit(client, monkeypatch, worker):
    # Run the job with the worker off (the fake paged run sends 3 pages),
    # then turn it on with exactly those 3 pages allowed.
    monkeypatch.setattr(worker, "omr_worker_url", None)
    headers = _register_and_login(client, "quota-rerun@example.com")
    _fake_run_omr_paged(monkeypatch)
    job_id = _start_paged_job(client, headers)["id"]

    monkeypatch.setattr(worker, "omr_worker_url", "https://omr-worker.test")
    monkeypatch.setattr(worker, "omr_monthly_page_limit", 3)
    monkeypatch.setattr(omr_routes, "rerun_page", lambda *a, **k: pytest.fail("rerun sent a page past the cap"))

    response = client.post(f"/omr/jobs/{job_id}/pages/2/rerun", headers=headers)
    assert response.status_code == 429
    assert response.json()["detail"] == LIMIT_MESSAGE


# --- mid-run safety net ----------------------------------------------------


def test_runner_stops_sending_pages_at_the_limit(client, db_session, worker, monkeypatch):
    # Admitted, but another job has since sent a page: 1 + 3 > 3, so the
    # third page is never sent and the job fails with the limit message.
    monkeypatch.setattr(worker, "omr_monthly_page_limit", 3)
    _seed(db_session, pages_done=1, pages_total=1)
    job = OmrJob(user_id="someone", status=OmrJobStatus.pending, source_file_path=save_file(_pdf(3), suffix=".pdf"))
    db_session.add(job)
    db_session.commit()

    sent: list[int] = []

    def fake_transcribe(page, page_pdf, page_dir, engine):
        sent.append(page)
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
