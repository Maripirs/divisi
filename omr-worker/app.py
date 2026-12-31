"""Divisi OMR worker: scanned score (PDF or image) in, MusicXML out.

A thin HTTP wrapper around the Audiveris CLI, built to run on Cloud Run
with one request per instance. The Audiveris invocation matches the
Divisi backend's `Backend/app/omr/audiveris.py` (batch export, raised
per-step timeout); the optional `page` parameter matches
`Backend/app/omr/paged.py`, which runs each page as its own one-page book
so one bad page cannot sink the rest.

Endpoints:
  GET  /healthz                      -> 200 "ok"
  POST /transcribe[?page=N][&lang=L] -> 200 .mxl (or .zip of several .mxl)
                                        or a JSON error with the log tail

Configuration (environment):
  WORKER_TOKEN         shared secret, sent by callers as X-Worker-Token.
                       Required unless ALLOW_NO_TOKEN=1 (local dev only).
  AUDIVERIS_BIN        path to the Audiveris launcher (default "audiveris").
  AUDIVERIS_STEP_TIMEOUT_SECONDS  Audiveris's own per-step timeout
                       (default 1800; its built-in 120 s is too tight for
                       real choral scans).
  JOB_TIMEOUT_SECONDS  wall clock limit for one Audiveris run (default
                       3300, under Cloud Run's 3600 s request timeout).
  MAX_UPLOAD_MB        upload cap (default 30; Cloud Run's HTTP/1 request
                       body limit is 32 MiB).
  OCR_LANGUAGES        default Tesseract languages, e.g. "eng" or
                       "eng+lat" (default every language the image
                       ships, "eng+lat+deu+fra+spa+ita").
  TESSDATA_PREFIX      directory holding the *.traineddata files.
"""

from __future__ import annotations

import asyncio
import hmac
import io
import os
import re
import shutil
import signal
import sys
import tempfile
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path

from starlette.applications import Starlette
from starlette.datastructures import UploadFile
from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse, Response
from starlette.routing import Route

MXL_MEDIA_TYPE = "application/vnd.recordare.musicxml"
ZIP_MEDIA_TYPE = "application/zip"
LOG_TAIL_BYTES = 4000
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp"}
ALLOWED_SUFFIXES = IMAGE_SUFFIXES | {".pdf"}
_LANG_SPEC = re.compile(r"^[a-z_]{3,8}(\+[a-z_]{3,8})*$")
# Every language the image ships (TESSDATA_LANGS in the Dockerfile). Mixing
# them costs about 3 s a page and reads Latin lyrics noticeably better.
DEFAULT_OCR_LANGUAGES = "eng+lat+deu+fra+spa+ita"
# Audiveris drops a whole text line when one word's font looks bigger than
# 5 interlines. Tesseract gives a lone "_" (a melisma line carried into the
# start of a system) a font over that, so a system that opens with one lost
# its whole lyric line. 8 keeps those lines.
MAX_TEXT_FONT_INTERLINES = 8


class ConfigError(RuntimeError):
    pass


@dataclass(frozen=True)
class Settings:
    token: str | None
    audiveris_bin: str
    step_timeout_s: int
    job_timeout_s: float
    max_upload_bytes: int
    ocr_languages: str
    tessdata_dir: Path | None

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> Settings:
        env = dict(os.environ if env is None else env)
        token = env.get("WORKER_TOKEN") or None
        if token is None and env.get("ALLOW_NO_TOKEN") != "1":
            raise ConfigError(
                "WORKER_TOKEN is not set. Set it, or set ALLOW_NO_TOKEN=1 for local dev only."
            )
        tessdata = env.get("TESSDATA_PREFIX")
        return cls(
            token=token,
            audiveris_bin=env.get("AUDIVERIS_BIN", "audiveris"),
            step_timeout_s=int(env.get("AUDIVERIS_STEP_TIMEOUT_SECONDS", "1800")),
            job_timeout_s=float(env.get("JOB_TIMEOUT_SECONDS", "3300")),
            max_upload_bytes=int(float(env.get("MAX_UPLOAD_MB", "30")) * 1024 * 1024),
            ocr_languages=env.get("OCR_LANGUAGES", DEFAULT_OCR_LANGUAGES),
            tessdata_dir=Path(tessdata) if tessdata else None,
        )


class JobError(Exception):
    def __init__(self, status: int, message: str, log_tail: str = ""):
        super().__init__(message)
        self.status = status
        self.message = message
        self.log_tail = log_tail


def _error(status: int, message: str, log_tail: str = "") -> JSONResponse:
    body: dict[str, str] = {"error": message}
    if log_tail:
        body["log_tail"] = log_tail
    return JSONResponse(body, status_code=status)


def log_tail(log_path: Path, limit: int = LOG_TAIL_BYTES) -> str:
    try:
        data = log_path.read_bytes()
    except OSError:
        return ""
    tail = data[-limit:].decode("utf-8", errors="replace").strip()
    return ("..." + tail) if len(data) > limit else tail


def extract_page(source: Path, page: int, dest: Path) -> Path:
    """Write page `page` (1-based) of PDF `source` to its own PDF."""
    from pypdf import PdfReader, PdfWriter

    try:
        reader = PdfReader(source)
        count = len(reader.pages)
    except Exception as exc:  # noqa: BLE001 - any parse failure is a bad upload
        raise JobError(400, f"could not read PDF: {exc}") from exc
    if not 1 <= page <= count:
        raise JobError(400, f"page {page} out of range (PDF has {count} page(s))")
    writer = PdfWriter()
    writer.add_page(reader.pages[page - 1])
    with open(dest, "wb") as fh:
        writer.write(fh)
    return dest


async def run_audiveris(settings: Settings, source: Path, out_dir: Path, languages: str) -> list[Path]:
    """Run Audiveris in batch mode on `source`, exporting into `out_dir`.
    Returns the exported .mxl files (sorted). Raises JobError on failure."""
    if shutil.which(settings.audiveris_bin) is None:
        raise JobError(503, f"Audiveris executable '{settings.audiveris_bin}' not found")

    out_dir.mkdir(parents=True, exist_ok=True)
    log_path = out_dir / "audiveris.log"
    cmd = [
        settings.audiveris_bin,
        "-batch",
        "-export",
        "-constant",
        f"org.audiveris.omr.Main.sheetStepTimeOut={settings.step_timeout_s}",
        "-constant",
        f"org.audiveris.omr.text.Language.defaultSpecification={languages}",
        "-constant",
        f"org.audiveris.omr.text.TextLine.maxFontSize={MAX_TEXT_FONT_INTERLINES}",
        "-output",
        str(out_dir),
        str(source),
    ]
    with open(log_path, "wb") as log:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            start_new_session=True,  # own process group, so a timeout kills the JVM too
        )
        assert proc.stdout is not None

        async def pump() -> None:
            # Tee to our stdout (Cloud Logging) and to the per-job log file.
            assert proc.stdout is not None
            async for line in proc.stdout:
                sys.stdout.buffer.write(line)
                sys.stdout.flush()
                log.write(line)

        try:
            await asyncio.wait_for(asyncio.gather(pump(), proc.wait()), settings.job_timeout_s)
        except TimeoutError:
            _kill_group(proc)
            await proc.wait()
            log.flush()
            raise JobError(
                504, f"Audiveris exceeded {settings.job_timeout_s:.0f} s", log_tail(log_path)
            ) from None
        except asyncio.CancelledError:
            _kill_group(proc)
            raise

    code = proc.returncode
    if code != 0:
        raise JobError(422, f"Audiveris failed (exit {code})", log_tail(log_path))
    exported = sorted(out_dir.rglob("*.mxl"))
    if not exported:
        raise JobError(422, "Audiveris finished but exported no MusicXML", log_tail(log_path))
    return exported


def _kill_group(proc: asyncio.subprocess.Process) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def available_languages(settings: Settings) -> set[str] | None:
    """Installed Tesseract languages, or None if unknown (no TESSDATA_PREFIX)."""
    if settings.tessdata_dir is None:
        return None
    return {p.stem for p in settings.tessdata_dir.glob("*.traineddata")}


async def _save_upload(upload: UploadFile, dest: Path, limit: int) -> int:
    size = 0
    with open(dest, "wb") as fh:
        while chunk := await upload.read(1024 * 1024):
            size += len(chunk)
            if size > limit:
                raise JobError(413, f"upload exceeds {limit // (1024 * 1024)} MB")
            fh.write(chunk)
    return size


def create_app(settings: Settings | None = None) -> Starlette:
    settings = settings or Settings.from_env()
    # Audiveris holds gigabytes of heap per run: never run two at once.
    busy = asyncio.Lock()

    def authorized(request: Request) -> bool:
        if settings.token is None:
            return True
        sent = request.headers.get("x-worker-token", "")
        return hmac.compare_digest(sent.encode(), settings.token.encode())

    async def healthz(request: Request) -> Response:
        return PlainTextResponse("ok")

    async def transcribe(request: Request) -> Response:
        if not authorized(request):
            return _error(401, "missing or bad X-Worker-Token")

        declared = request.headers.get("content-length")
        if declared and declared.isdigit() and int(declared) > settings.max_upload_bytes + 64 * 1024:
            return _error(413, f"upload exceeds {settings.max_upload_bytes // (1024 * 1024)} MB")

        page_raw = request.query_params.get("page")
        page: int | None = None
        if page_raw is not None:
            if not page_raw.isdigit() or int(page_raw) < 1:
                return _error(400, "page must be a positive integer (1-based)")
            page = int(page_raw)

        languages = request.query_params.get("lang", settings.ocr_languages)
        if not _LANG_SPEC.match(languages):
            return _error(400, "lang must look like 'eng' or 'eng+lat'")
        installed = available_languages(settings)
        if installed is not None:
            missing = [lang for lang in languages.split("+") if lang not in installed]
            if missing:
                return _error(
                    400,
                    f"OCR language(s) not installed: {', '.join(missing)}; "
                    f"available: {', '.join(sorted(installed))}",
                )

        if busy.locked():
            return _error(503, "worker busy, one transcription at a time")

        async with busy:
            started = time.monotonic()
            with tempfile.TemporaryDirectory(prefix="omr-") as tmp:
                work = Path(tmp)
                try:
                    async with request.form(max_files=1, max_fields=10) as form:
                        upload = form.get("file")
                        if not isinstance(upload, UploadFile):
                            return _error(400, "multipart field 'file' is required")
                        suffix = Path(upload.filename or "").suffix.lower()
                        if suffix not in ALLOWED_SUFFIXES:
                            return _error(
                                400,
                                f"unsupported file type '{suffix or '?'}'; "
                                f"send one of {', '.join(sorted(ALLOWED_SUFFIXES))}",
                            )
                        source = work / f"input{suffix}"
                        await _save_upload(upload, source, settings.max_upload_bytes)

                    if page is not None:
                        if suffix == ".pdf":
                            source = extract_page(source, page, work / "page.pdf")
                        elif page != 1:
                            return _error(400, "an image upload only has page 1")

                    exported = await run_audiveris(settings, source, work / "out", languages)
                except JobError as exc:
                    return _error(exc.status, exc.message, exc.log_tail)

                elapsed = f"{time.monotonic() - started:.1f}"
                headers = {"X-Omr-Seconds": elapsed, "X-Omr-Movements": str(len(exported))}
                if len(exported) == 1:
                    return Response(
                        exported[0].read_bytes(),
                        media_type=MXL_MEDIA_TYPE,
                        headers={
                            **headers,
                            "Content-Disposition": 'attachment; filename="score.mxl"',
                        },
                    )
                # A book with several movements exports one .mxl each.
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as zf:
                    for path in exported:
                        zf.write(path, arcname=path.name)
                return Response(
                    buf.getvalue(),
                    media_type=ZIP_MEDIA_TYPE,
                    headers={**headers, "Content-Disposition": 'attachment; filename="movements.zip"'},
                )

    return Starlette(
        routes=[
            Route("/healthz", healthz, methods=["GET"]),
            Route("/transcribe", transcribe, methods=["POST"]),
        ]
    )


def _module_app() -> Starlette:
    try:
        return create_app()
    except ConfigError as exc:
        # Refuse to start: uvicorn exits non-zero and Cloud Run marks the
        # revision unhealthy instead of serving an open endpoint.
        print(f"omr-worker: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc


app = _module_app()
