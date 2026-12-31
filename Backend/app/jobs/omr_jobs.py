"""Background-task-based OMR job runner (not a real queue yet — see
Backend/plan.md backlog: "Real job queue (Celery/RQ) if background-task
processing proves too slow/blocking").

FastAPI's `BackgroundTasks` runs this in the same process after the
response is sent, so it needs its own DB session rather than the
request-scoped one `get_db` hands to route handlers. Looked up via the
`app.db.session` module (not `from ... import SessionLocal`) so tests can
monkeypatch `app.db.session.SessionLocal` to the test engine and have
that take effect here too.
"""

from __future__ import annotations

from pathlib import Path

import pymupdf

from datetime import datetime, timezone

from app.core.config import get_settings
from app.db import session as db_session
from app.db.models import DraftKind, OmrJob, OmrJobStatus, PieceVersion, VersionSource, VersionStatus
from app.omr.cleanup import clean_score
from app.omr.paged import run_omr_paged
from app.omr.pipeline import OmrEngineUnavailable, run_omr
from app.omr.quota import check_before_page, usage_context
from app.services.pieces import add_version, detect_has_lyrics, get_piece_or_404, working_draft
from app.storage.files import load_file, resolve_existing_source_path, save_file


def _page_count(path: Path) -> int:
    """Page count of a PDF (or 1 for a plain image / an unreadable file),
    to decide whether the paged pipeline is worth it."""
    try:
        with pymupdf.open(path) as doc:
            return doc.page_count
    except Exception:  # noqa: BLE001 - a non-PDF or garbage input is just "one page"
        return 1


def _job_output_dir(job_id: str) -> Path:
    return Path(get_settings().storage_dir) / "omr_jobs" / job_id


def run_omr_job(job_id: str) -> None:
    db = db_session.SessionLocal()
    try:
        job = db.get(OmrJob, job_id)
        if job is None:
            return

        job.status = OmrJobStatus.running
        db.commit()

        settings = get_settings()
        storage_dir = Path(settings.storage_dir)
        # `source_file_path` may be an `obj/...` object-storage key, not a
        # plain `storage_dir`-relative name. Resolve it (materializing from
        # object storage into the local cache if needed) so the engine gets
        # a real filesystem path.
        try:
            source_path = resolve_existing_source_path(job.source_file_path)
        except FileNotFoundError as exc:
            job.status = OmrJobStatus.failed
            job.error_message = f"source file not found: {exc}"
            db.commit()
            return
        output_dir = _job_output_dir(job_id)

        # A multi-page PDF is transcribed page-by-page and re-merged so one
        # bad page doesn't sink the whole book export (Audiveris's
        # all-or-nothing default). A single page, or an Audiveris that
        # isn't installed, falls back to the B8 single-run pipeline. With
        # the remote worker it is always paged: one page per request keeps
        # each upload under the worker's size cap.
        page_count = _page_count(source_path)
        use_paged = (settings.omr_paged_multipage or bool(settings.omr_worker_url)) and page_count > 1

        def _on_page_done(done: int, total: int) -> None:
            """Best-effort progress for the Tracks-tab "page X of Y"
            readout. Its own commit so a poll mid-run sees it; a failure
            here must never sink the job, so swallow."""
            try:
                job.pages_done = done
                job.pages_total = total
                db.commit()
            except Exception:  # noqa: BLE001
                db.rollback()

        def _before_page(page: int, total: int) -> None:
            """The monthly page cap's safety net: raises
            `OmrPageLimitReached` (and so fails the job with its message)
            rather than send a page past the limit."""
            check_before_page(db)

        # The worker client writes each page it sends to the usage
        # ledger under this job (`app/omr/quota.py`).
        try:
            with usage_context(job.id, "page" if use_paged else "single"):
                if use_paged:
                    # E11: commit the paged result-path fields up front so the
                    # read endpoints (`/paged-report`, `/pages/{n}/musicxml`,
                    # `/result/musicxml`) serve the streamed merge while the job
                    # is still `running`. These are the deterministic paths
                    # `_finalize_paged_run` (re)writes after every page; the
                    # endpoints 404 on `path.is_file()` until page 1's finalize
                    # has actually created the files, which is the right transient
                    # behaviour. `needs_review` is provisional here; the
                    # end-of-run block below is still the authority and overwrites
                    # it (and the paths) with the real values from `report`.
                    job.paged = True
                    job.needs_review = True
                    # "Page 0 of N" from the start, so a poll before page 1
                    # finishes (minutes, on a real scan) already knows the total.
                    job.pages_done = 0
                    job.pages_total = page_count
                    job.paged_report_path = str(
                        (output_dir / "paged-report.json").relative_to(storage_dir)
                    )
                    job.result_musicxml_path = str(
                        (output_dir / "score.musicxml").relative_to(storage_dir)
                    )
                    job.result_midi_path = str(
                        (output_dir / "score.mid").relative_to(storage_dir)
                    )
                    db.commit()
                    try:
                        musicxml_path, midi_path, report = run_omr_paged(
                            source_path, output_dir, on_page_done=_on_page_done, before_page=_before_page
                        )
                    except OmrEngineUnavailable:
                        # Audiveris missing: fall back to the single-run pipeline
                        # and undo the eager paged fields. The end-of-run block
                        # below sets the real single-run result paths from the
                        # `run_omr` return.
                        job.paged = False
                        job.paged_report_path = None
                        job.pages_done = None
                        job.pages_total = None
                        musicxml_path, midi_path = run_omr(source_path, output_dir)
                        report = None
                else:
                    # A single run has no page count; the one from creation
                    # (`POST /omr/jobs`, for the cap's reservation) goes.
                    job.pages_total = None
                    _before_page(1, 1)
                    musicxml_path, midi_path = run_omr(source_path, output_dir)
                    report = None
        except Exception as exc:  # noqa: BLE001 — any engine/parse failure must land the job as `failed`, never leave it stuck `running`
            job.status = OmrJobStatus.failed
            job.error_message = str(exc) or exc.__class__.__name__
            db.commit()
            return

        # Link each voice into one part and snap its clef on the final score
        # only (the per-page partial merges stay raw). Never raises; on a
        # failure the raw score stays the result and the report says so.
        cleanup = clean_score(musicxml_path, midi_path, output_dir)

        job.status = OmrJobStatus.done
        job.result_musicxml_path = str(musicxml_path.relative_to(storage_dir))
        job.result_midi_path = str(midi_path.relative_to(storage_dir))
        if report is not None:
            job.paged = True
            job.needs_review = report.needs_review
            job.paged_report_path = str(
                (output_dir / "paged-report.json").relative_to(storage_dir)
            )
        if cleanup.needs_review:
            job.needs_review = True
        db.commit()

        # Job started against an existing track ("Generate music from PDF"
        # on the Tracks tab): land the cleaned MusicXML as a *draft* version on
        # that piece automatically. No submit/approve/distribute — OMR
        # output is rough, so an admin reviews it before it goes live.
        if job.piece_id is not None:
            try:
                _import_draft_version(job, db)
            except Exception as exc:  # noqa: BLE001 — a post-processing failure must land the job as `failed`, not leave a stuck `done`
                db.rollback()
                job.status = OmrJobStatus.failed
                job.error_message = str(exc) or exc.__class__.__name__
                db.commit()
    finally:
        db.close()


def draft_music_file(job: OmrJob) -> tuple[str, str, bool]:
    """The file a job's draft gets: `(stored copy, display name, has_lyrics)`.

    The cleaned MusicXML (`clean_score` rewrites `score.musicxml` in place),
    since Review & edit only opens MusicXML and it is the only form that
    keeps lyrics. A job with no MusicXML on disk falls back to its MIDI,
    which never carries lyrics. Always an own copy, not a pointer at the
    job's output: a version's file must outlive the job. Shared with
    `POST /omr/jobs/{id}/import`, so both paths import the same file."""
    if job.result_musicxml_path:
        try:
            data = load_file(job.result_musicxml_path)
        except FileNotFoundError:
            data = None
        if data:
            suffix = Path(job.result_musicxml_path).suffix or ".musicxml"
            name = f"score{suffix}"
            return save_file(data, suffix=suffix), name, detect_has_lyrics(data, name)
    suffix = Path(job.result_midi_path).suffix
    return save_file(load_file(job.result_midi_path), suffix=suffix), f"score{suffix}", False


def _import_draft_version(job: OmrJob, db) -> None:
    """Turn a finished job's cleaned MusicXML into a draft `PieceVersion` on
    `job.piece_id`. Deliberately does NOT reuse `POST /omr/jobs/{id}/import`
    (`app/api/routes/omr.py`): that path never carries the piece's current
    PDF forward, so an OMR'd draft would lose its readable score. Here the
    latest version's PDF is passed through so the draft has both."""
    piece = get_piece_or_404(job.piece_id, db)

    # One working-draft slot per track: a new generate run replaces whatever
    # unpublished draft is sitting there (B17). History is kept — the old one
    # goes to `rejected`, not deleted.
    stale = working_draft(piece.id, db)
    if stale is not None:
        stale.status = VersionStatus.rejected
        stale.reviewed_by = job.user_id
        stale.reviewed_at = datetime.now(timezone.utc)
        db.flush()

    file_path, file_name, has_lyrics = draft_music_file(job)

    latest = (
        db.query(PieceVersion)
        .filter(PieceVersion.piece_id == piece.id)
        .order_by(PieceVersion.created_at.desc())
        .first()
    )
    add_version(
        piece=piece,
        created_by=job.user_id,
        file_path=file_path,
        file_name=file_name,
        source=VersionSource.modification,
        has_lyrics=has_lyrics,
        draft_kind=DraftKind.omr,
        db=db,
        pdf_file_path=latest.pdf_file_path if latest is not None else None,
        pdf_file_name=latest.pdf_file_name if latest is not None else None,
    )
