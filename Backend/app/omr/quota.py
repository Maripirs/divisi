"""Monthly cap on pages sent to the Cloud Run OMR worker
(`OMR_MONTHLY_PAGE_LIMIT`), so a runaway month can't run up the bill.

The worker costs per page read, so the unit is a page sent to it. Counted
from the `omr_worker_usage` ledger: `app/omr/worker.py` writes a row for
every request the worker accepted for processing (`record_sent`), whether
the page then read, failed or timed out, and whether it came from a job, a
page rerun or anything else. Rows are never deleted, so deleting a piece
(and with it its jobs) gives nothing back. The month is the calendar month
(UTC) of `sent_at`.

On top of what was sent, a job in flight (pending or running) *reserves*
the pages it hasn't sent yet: `pages_total` (1 for a single-run job, the
PDF's page count from creation for a paged one) minus its own `page` /
`single` rows. The two never count the same page: once a page's request is
in the ledger it leaves the reservation. A job that hasn't moved in
`_IN_FLIGHT_WINDOW` is taken as stuck (a restart mid-run leaves it
`running` forever) and stops reserving.

Checked at job creation (the whole PDF's page count, known up front), by
`POST /omr/quota/check` (the same, before "New piece from PDF" creates
anything) and before a page rerun (one page), all refusing with HTTP 429
and `LIMIT_MESSAGE`. The job runner checks again before every page it
sends (`check_before_page`), against what has actually been sent, so jobs
admitted at the same moment can't overshoot by more than a page or so
each; a job stopped there fails with the same message.

Only with `omr_worker_url` set: a local `audiveris` costs nothing, is
never recorded and never capped.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone

import pymupdf
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db import session as db_session_module
from app.db.models import OmrJob, OmrJobStatus, OmrWorkerUsage

__all__ = [
    "LIMIT_MESSAGE",
    "OmrPageLimitReached",
    "cap_applies",
    "check_before_page",
    "check_room_for",
    "month_start",
    "page_count_of",
    "pages_used",
    "record_sent",
    "usage_context",
]

logger = logging.getLogger(__name__)

# Shown as is to the person starting a job, and stored as the job's
# `error_message` when the runner stops mid-run. The frontend matches on
# this exact text to translate it (`Frontend/src/lib/omr/jobState.ts`).
LIMIT_MESSAGE = "Monthly score-reading limit reached. It resets on the 1st."

# Longer than one page can take (`omr_worker_timeout_seconds` is ~1 h),
# short enough that a job orphaned by a restart frees its pages the same day.
_IN_FLIGHT_WINDOW = timedelta(hours=3)

# The kinds a job's own pages are recorded as; a `rerun` is extra.
_JOB_KINDS = ("page", "single")

# Who is sending: `(job_id, kind)` for the ledger row, set by the job
# runner and the rerun route around the engine call (`usage_context`).
_sender: ContextVar[tuple[str | None, str]] = ContextVar("omr_worker_sender", default=(None, "other"))


class OmrPageLimitReached(Exception):
    """This month's worker pages are used up."""

    def __init__(self) -> None:
        super().__init__(LIMIT_MESSAGE)


def cap_applies() -> bool:
    """Only the remote worker costs money; a local `audiveris` is free."""
    return bool(get_settings().omr_worker_url)


def page_count_of(data: bytes) -> int:
    """The pages in an upload still in memory: what a new job will send
    to the worker, and what one request to it costs. Only a PDF has pages
    to count; anything else is one."""
    if not data.startswith(b"%PDF"):
        return 1
    try:
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            return max(doc.page_count, 1)
    except Exception:  # noqa: BLE001 - an unreadable PDF still costs at least a page
        return 1


@contextmanager
def usage_context(job_id: str | None, kind: str) -> Iterator[None]:
    """Attribute the worker requests made inside to `job_id` as `kind`."""
    token = _sender.set((job_id, kind))
    try:
        yield
    finally:
        _sender.reset(token)


def record_sent(pages: int) -> None:
    """Write one ledger row for a request the worker accepted. Its own
    short session and commit, so the row stays even if the job then fails
    and rolls back. Never raises: a ledger failure is logged and the
    transcription goes on (the runner's per-page check and the Cloud
    billing cutoff still stand)."""
    job_id, kind = _sender.get()
    try:
        db = db_session_module.SessionLocal()
        try:
            db.add(OmrWorkerUsage(job_id=job_id, kind=kind, pages=pages))
            db.commit()
        finally:
            db.close()
    except Exception:  # noqa: BLE001 - see docstring
        logger.exception("could not record %d OMR worker page(s) for job %s (%s)", pages, job_id, kind)


def month_start(now: datetime | None = None) -> datetime:
    """Midnight UTC on the 1st of `now`'s month."""
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def _next_month_start(start: datetime) -> datetime:
    return start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)


def _sent_this_month(db: Session, now: datetime | None) -> int:
    start = month_start(now)
    total = (
        db.query(func.coalesce(func.sum(OmrWorkerUsage.pages), 0))
        .filter(OmrWorkerUsage.sent_at >= start, OmrWorkerUsage.sent_at < _next_month_start(start))
        .scalar()
    )
    return int(total or 0)


def _reserved(db: Session, now: datetime | None) -> int:
    """Pages jobs in flight are still to send."""
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    jobs = (
        db.query(OmrJob.id, OmrJob.pages_total)
        .filter(
            OmrJob.status.in_((OmrJobStatus.pending, OmrJobStatus.running)),
            OmrJob.updated_at >= now - _IN_FLIGHT_WINDOW,
        )
        .all()
    )
    if not jobs:
        return 0
    sent = dict(
        db.query(OmrWorkerUsage.job_id, func.sum(OmrWorkerUsage.pages))
        .filter(OmrWorkerUsage.job_id.in_([job_id for job_id, _ in jobs]), OmrWorkerUsage.kind.in_(_JOB_KINDS))
        .group_by(OmrWorkerUsage.job_id)
        .all()
    )
    return sum(max((pages_total or 1) - int(sent.get(job_id) or 0), 0) for job_id, pages_total in jobs)


def pages_used(db: Session, *, now: datetime | None = None, reserve: bool = True) -> int:
    """Worker pages this month: sent so far, plus (with `reserve`) the
    pages still to come on jobs in flight."""
    return _sent_this_month(db, now) + (_reserved(db, now) if reserve else 0)


def check_room_for(db: Session, pages: int, *, now: datetime | None = None) -> None:
    """Raise `OmrPageLimitReached` if `pages` more would go over this
    month's limit. A no-op without the worker."""
    if not cap_applies():
        return
    limit = get_settings().omr_monthly_page_limit
    if pages_used(db, now=now) + pages > limit:
        raise OmrPageLimitReached()


def check_before_page(db: Session, *, now: datetime | None = None) -> None:
    """The runner's safety net before sending one more page: what has
    actually been sent this month (this job's pages so far included),
    plus this page, must fit the limit. Other jobs' reservations don't
    count here, or two jobs in flight could each stop the other."""
    if not cap_applies():
        return
    limit = get_settings().omr_monthly_page_limit
    if pages_used(db, now=now, reserve=False) + 1 > limit:
        raise OmrPageLimitReached()
