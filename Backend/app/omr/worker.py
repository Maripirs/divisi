"""Remote Audiveris: POST a scan to the Cloud Run OMR worker
(`omr-worker/`, see its README for the API) and save the `.mxl` it
returns, as a drop-in for the local subprocess in `audiveris.py`.

`run_audiveris` dispatches here when `omr_worker_url` is set. The paging
stays on this side: `app/jobs/omr_jobs.py` always takes the paged path
for a multi-page PDF when the worker is configured, so `paged.py` splits
the book and calls the engine once per one-page PDF. That keeps every
upload under the worker's 30 MB cap (Cloud Run's 32 MiB HTTP/1 limit),
gives the job its per-page progress, and lets one bad page fail alone.

Errors: the worker answers JSON `{"error", "log_tail"}`; both go into the
raised `OmrEngineError` and into `audiveris.log` in the output dir, the
same file the local path leaves behind. A 503 (busy) or a connection
failure is retried once. A 401, or a worker still unreachable after the
retry, raises `OmrRunAborted`, which stops a paged run instead of
failing every remaining page the same way.

Usage: every request the worker accepted for processing is written to the
`omr_worker_usage` ledger the monthly page cap counts from
(`app/omr/quota.py`), retries included. "Accepted" means it may have run
Audiveris: a 200, a 422 (Audiveris failed), any other 5xx but 503, a
timeout waiting for the answer, or a connection dropped mid-request. Not
recorded: a request that never connected, a 503 (busy, or Cloud Run with
no instance to give) and any other 4xx, all refused before Audiveris
starts, so they cost nothing meaningful.
"""

from __future__ import annotations

import io
import time
import zipfile
from pathlib import Path, PurePosixPath

import httpx

from app.core.config import get_settings
from app.omr.audiveris import OmrEngineError, OmrRunAborted
from app.omr.quota import page_count_of, record_sent

__all__ = ["run_audiveris_remote"]

_MXL_SUFFIX = ".mxl"
_ZIP_MEDIA_TYPE = "application/zip"
_CONNECT_TIMEOUT_SECONDS = 30.0
# Failures worth one more try: the request never reached a worker, or the
# connection dropped before a response (e.g. an instance recycled).
_RETRYABLE_TRANSPORT_ERRORS = (httpx.ConnectError, httpx.ConnectTimeout, httpx.RemoteProtocolError)


def _ran(status_code: int) -> bool:
    """Whether a worker answer means it took the upload to Audiveris (see
    the module docstring): what the ledger records."""
    return status_code in (200, 422) or (status_code >= 500 and status_code != 503)


def _make_client(timeout: httpx.Timeout) -> httpx.Client:
    """Seam for tests, which swap in an `httpx.MockTransport`."""
    return httpx.Client(timeout=timeout)


def _upload_name(source_path: Path, data: bytes) -> str:
    """The worker picks its input type from the filename's suffix. An
    upload saved without one is still a PDF if it says so."""
    if source_path.suffix:
        return source_path.name
    return f"{source_path.name or 'score'}.pdf" if data.startswith(b"%PDF") else source_path.name


def _error_detail(response: httpx.Response) -> tuple[str, str]:
    """`(error, log_tail)` from a worker error response, tolerating a
    non-JSON body (e.g. a Cloud Run front-end error page)."""
    try:
        body = response.json()
    except ValueError:
        return response.text.strip()[:500] or response.reason_phrase, ""
    if not isinstance(body, dict):
        return str(body)[:500], ""
    return str(body.get("error") or response.reason_phrase), str(body.get("log_tail") or "")


def _write_log(log_path: Path, text: str) -> None:
    try:
        log_path.write_text(text.rstrip() + "\n", encoding="utf-8")
    except OSError:
        pass


def _save_result(response: httpx.Response, source_path: Path, output_dir: Path) -> list[Path]:
    """Write the worker's `.mxl` (or every `.mxl` in its zip of
    movements) into `output_dir`, returning the written paths sorted."""
    media_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if media_type != _ZIP_MEDIA_TYPE:
        out = output_dir / f"{source_path.stem or 'score'}{_MXL_SUFFIX}"
        out.write_bytes(response.content)
        return [out]

    written: list[Path] = []
    try:
        with zipfile.ZipFile(io.BytesIO(response.content)) as zf:
            for name in zf.namelist():
                base = PurePosixPath(name).name  # never trust member paths
                if not base.endswith(_MXL_SUFFIX):
                    continue
                out = output_dir / base
                out.write_bytes(zf.read(name))
                written.append(out)
    except zipfile.BadZipFile as exc:
        raise OmrEngineError(f"omr worker returned a bad zip: {exc}") from exc
    return sorted(written)


def run_audiveris_remote(source_path: Path, output_dir: Path) -> Path:
    """POST `source_path` (a one-page PDF or an image, normally) to the
    worker and save the result in `output_dir`. Returns the `.mxl` path,
    like the local `run_audiveris`.

    Several movements come back as a zip; every `.mxl` in it is saved and
    the first (sorted by name) is returned, which is exactly what the
    local path does with Audiveris's several exported files."""
    settings = get_settings()
    url = f"{settings.omr_worker_url.rstrip('/')}/transcribe"
    output_dir.mkdir(parents=True, exist_ok=True)
    log_path = output_dir / "audiveris.log"

    data = source_path.read_bytes()
    cap = int(settings.omr_worker_max_upload_mb * 1024 * 1024)
    if len(data) > cap:
        raise OmrEngineError(
            f"{source_path.name} is {len(data) / (1024 * 1024):.1f} MB, over the OMR worker's "
            f"{settings.omr_worker_max_upload_mb:g} MB upload limit"
        )

    headers = {"X-Worker-Token": settings.omr_worker_token or ""}
    files = {"file": (_upload_name(source_path, data), data)}
    timeout = httpx.Timeout(settings.omr_worker_timeout_seconds, connect=_CONNECT_TIMEOUT_SECONDS)

    pages = page_count_of(data)
    response: httpx.Response | None = None
    with _make_client(timeout) as client:
        for attempt in (1, 2):
            last = attempt == 2
            try:
                response = client.post(url, headers=headers, files=files)
            except _RETRYABLE_TRANSPORT_ERRORS as exc:
                # A dropped connection may have reached Audiveris; one that
                # never connected didn't.
                if isinstance(exc, httpx.RemoteProtocolError):
                    record_sent(pages)
                if last:
                    message = f"omr worker unreachable at {url}: {exc!r}"
                    _write_log(log_path, message)
                    raise OmrRunAborted(message) from exc
                time.sleep(settings.omr_worker_retry_delay_seconds)
                continue
            except httpx.TimeoutException as exc:
                record_sent(pages)
                message = f"omr worker did not answer within {settings.omr_worker_timeout_seconds:g} s"
                _write_log(log_path, message)
                raise OmrEngineError(message) from exc
            except httpx.HTTPError as exc:
                # Failed somewhere past connecting: count it, to be safe.
                record_sent(pages)
                message = f"omr worker request failed: {exc!r}"
                _write_log(log_path, message)
                raise OmrEngineError(message) from exc
            if _ran(response.status_code):
                record_sent(pages)
            if response.status_code == 503 and not last:
                time.sleep(settings.omr_worker_retry_delay_seconds)
                continue
            break

    assert response is not None
    if response.status_code != 200:
        error, tail = _error_detail(response)
        message = f"omr worker {response.status_code}: {error}"
        _write_log(log_path, f"{message}\n{tail}")
        full = f"{message}\n{tail}".rstrip()
        if response.status_code == 401:
            raise OmrRunAborted(f"{full} (check OMR_WORKER_TOKEN)")
        raise OmrEngineError(full)

    exported = _save_result(response, source_path, output_dir)
    if not exported:
        _write_log(log_path, "omr worker returned a zip with no .mxl in it")
        raise OmrEngineError("omr worker returned a zip with no .mxl in it")
    seconds = response.headers.get("x-omr-seconds", "?")
    _write_log(
        log_path,
        f"omr worker: {source_path.name} transcribed in {seconds} s, "
        f"{len(exported)} movement(s): {', '.join(p.name for p in exported)}",
    )
    return exported[0]
