"""Monthly cap on pages sent to the Cloud Run OMR worker
(`OMR_MONTHLY_PAGE_LIMIT`), so a runaway month can't run up the bill.

The worker costs per page read, so the unit is a page sent to it. Counted
from the `omr_jobs` rows created this calendar month (UTC), no counter of
its own:
  - a paged job (any multi-page PDF on the worker) has sent `pages_done`
    pages, failed ones included, since `on_page_done` fires per attempt;
  - a single-run job (one page, or an image) has sent 1 once it starts;
  - a job still pending or running also *reserves* the rest of its
    `pages_total`, so a new job can't be admitted into pages already
    promised to one in flight.

Checked at job creation (the whole PDF's page count, known up front) and
before a page rerun (one page), both refusing with HTTP 429 and
`LIMIT_MESSAGE`. The job runner checks again before every page it sends
(`check_before_page`), against what the other jobs have actually sent, so
two jobs admitted at the same moment can't overshoot by more than a page
or so each; a job stopped there fails with the same message.

Not counted: page reruns (`POST /omr/jobs/{id}/pages/{n}/rerun`). They
leave no row to count from; they are refused once the cap is reached, but
the page they send doesn't add to the total.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import OmrJob, OmrJobStatus

__all__ = [
    "LIMIT_MESSAGE",
    "OmrPageLimitReached",
    "cap_applies",
    "check_before_page",
    "check_room_for",
    "month_start",
    "pages_used",
]

# Shown as is to the person starting a job, and stored as the job's
# `error_message` when the runner stops mid-run. The frontend matches on
# this exact text to translate it (`Frontend/src/lib/omr/jobState.ts`).
LIMIT_MESSAGE = "Monthly score-reading limit reached. It resets on the 1st."


class OmrPageLimitReached(Exception):
    """This month's worker pages are used up."""

    def __init__(self) -> None:
        super().__init__(LIMIT_MESSAGE)


def cap_applies() -> bool:
    """Only the remote worker costs money; a local `audiveris` is free."""
    return bool(get_settings().omr_worker_url)


def month_start(now: datetime | None = None) -> datetime:
    """Midnight UTC on the 1st of `now`'s month."""
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def _next_month_start(start: datetime) -> datetime:
    return start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)


def _sent(job_status: OmrJobStatus, pages_done: int | None) -> int:
    if pages_done is not None:
        return pages_done
    return 0 if job_status == OmrJobStatus.pending else 1


def pages_used(
    db: Session,
    *,
    now: datetime | None = None,
    reserve: bool = True,
    exclude_job_id: str | None = None,
) -> int:
    """Worker pages this month: sent so far, plus (with `reserve`) the
    pages still to come on jobs in flight."""
    start = month_start(now)
    rows = (
        db.query(OmrJob.id, OmrJob.status, OmrJob.pages_done, OmrJob.pages_total)
        .filter(OmrJob.created_at >= start, OmrJob.created_at < _next_month_start(start))
        .all()
    )
    total = 0
    for job_id, job_status, pages_done, pages_total in rows:
        if job_id == exclude_job_id:
            continue
        sent = _sent(job_status, pages_done)
        if reserve and job_status in (OmrJobStatus.pending, OmrJobStatus.running):
            sent = max(sent, pages_total or 1)
        total += sent
    return total


def check_room_for(db: Session, pages: int, *, now: datetime | None = None) -> None:
    """Raise `OmrPageLimitReached` if `pages` more would go over this
    month's limit. A no-op without the worker."""
    if not cap_applies():
        return
    limit = get_settings().omr_monthly_page_limit
    if pages_used(db, now=now) + pages > limit:
        raise OmrPageLimitReached()


def check_before_page(db: Session, job_id: str, page: int, *, now: datetime | None = None) -> None:
    """The runner's safety net before sending `page` (1-based) of
    `job_id`: what every other job has actually sent, plus this job's
    pages up to and including this one, must fit the limit."""
    if not cap_applies():
        return
    limit = get_settings().omr_monthly_page_limit
    if pages_used(db, now=now, reserve=False, exclude_job_id=job_id) + page > limit:
        raise OmrPageLimitReached()
