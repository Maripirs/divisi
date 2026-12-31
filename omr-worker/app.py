"""Divisi OMR worker: scanned score (PDF or image) in, MusicXML out.

A thin HTTP wrapper around the Audiveris CLI, built to run on Cloud Run
with one request per instance. The Audiveris invocation matches the
Divisi backend's `Backend/app/omr/audiveris.py` (batch export, raised
per-step timeout); the optional `page` parameter matches
`Backend/app/omr/paged.py`, which runs each page as its own one-page book
so one bad page cannot sink the rest. A page Audiveris would see as over
its 20 MP limit (PDF pages render at 300 dpi) is scaled down first.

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
  LYRIC_REREAD         "1" (default) re-reads Audiveris's lyric lines with
                       Tesseract's LSTM engine before Audiveris links them
                       to notes (see lyric_reread.py); "0" turns it off.
  TESSERACT_BIN        the tesseract CLI for that re-read (default
                       "tesseract"; without it the re-read is skipped).
  TESSDATA_PREFIX      directory holding the *.traineddata files.
"""

from __future__ import annotations

import asyncio
import hmac
import io
import math
import os
import re
import shutil
import signal
import subprocess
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

import lyric_reread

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
# Wall clock cap for the one Tesseract run that re-reads a book's lyric lines.
REREAD_TIMEOUT_SECONDS = 300
_SHEET_XML = re.compile(r"^(sheet#\d+)/sheet#\d+\.xml$")
# Audiveris renders PDF pages at 300 dpi and refuses any image over 20 MP
# ("Too large image"). Bigger input is scaled down to MAX_PIXELS first,
# under the limit with room for rounding.
PDF_RENDER_DPI = 300
MAX_PIXELS = 18_000_000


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
    lyric_reread: bool = True
    tesseract_bin: str = "tesseract"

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
            lyric_reread=env.get("LYRIC_REREAD", "1") != "0",
            tesseract_bin=env.get("TESSERACT_BIN", "tesseract"),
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


def _scale_factor(width: float, height: float) -> float | None:
    """The factor that brings a width x height pixel image under
    MAX_PIXELS, or None when it is already small enough. Rounded down to
    three places, so the result stays under the cap after the PDF's own
    rounding and matches the X-Omr-Downscaled header exactly."""
    pixels = width * height
    if pixels <= MAX_PIXELS:
        return None
    return max(0.001, math.floor(math.sqrt(MAX_PIXELS / pixels) * 1000) / 1000)


def fit_pdf(source: Path, dest: Path) -> tuple[Path, float | None]:
    """Scale every page of PDF `source` that Audiveris would render over
    MAX_PIXELS (at PDF_RENDER_DPI) down so it fits, writing the result to
    `dest`. Returns the path Audiveris should get (`source` itself, byte for
    byte, when no page needs it or the PDF cannot be read) and the smallest
    factor applied. Scaling the page keeps it a PDF, so Audiveris still
    renders it itself: measured, a 2976x4209 pt page renders 12400x17537
    and is refused; scaled to 18 MP it renders 3567x5045 and runs."""
    from pypdf import PdfReader, PdfWriter

    try:
        reader = PdfReader(source)
        # Audiveris (PDFBox) renders the crop box; a /Rotate only swaps its
        # sides, so the pixel count is the same either way.
        factors = [
            _scale_factor(
                float(p.cropbox.width) * p.user_unit * PDF_RENDER_DPI / 72,
                float(p.cropbox.height) * p.user_unit * PDF_RENDER_DPI / 72,
            )
            for p in reader.pages
        ]
    except Exception:  # noqa: BLE001 - leave it to Audiveris to report
        return source, None
    if not any(factors):
        return source, None
    writer = PdfWriter(clone_from=reader)
    for page, factor in zip(writer.pages, factors):
        if factor:
            page.scale_by(factor)
    with open(dest, "wb") as fh:
        writer.write(fh)
    return dest, min(f for f in factors if f)


def fit_image(source: Path, dest_stem: Path) -> tuple[Path, float | None]:
    """Downscale image `source` (every frame of a multi-page TIFF) when it is
    over MAX_PIXELS, keeping the aspect ratio. Returns the path Audiveris
    should get (`source` itself, untouched, when it already fits or Pillow
    cannot read it) and the factor applied."""
    from PIL import Image, ImageSequence

    try:
        with Image.open(source) as img:
            factor = _scale_factor(*img.size)
            if factor is None:
                return source, None
            frames = []
            for frame in ImageSequence.Iterator(img):
                # Bilevel and palette images resize nearest-neighbour only,
                # and PNG cannot hold CMYK: go to gray or RGB first.
                if frame.mode not in ("L", "RGB"):
                    frame = frame.convert("L" if frame.mode in ("1", "I;16", "I") else "RGB")
                size = (max(1, int(frame.width * factor)), max(1, int(frame.height * factor)))
                frames.append(frame.resize(size, Image.Resampling.LANCZOS))
    except Image.DecompressionBombError as exc:
        raise JobError(400, f"image too large to read: {exc}") from exc
    except OSError:  # not an image Pillow knows; leave it to Audiveris
        return source, None
    if len(frames) > 1:
        dest = dest_stem.with_suffix(".tif")
        frames[0].save(dest, save_all=True, append_images=frames[1:])
    else:
        dest = dest_stem.with_suffix(".png")
        frames[0].save(dest)
    return dest, factor


def _audiveris_cmd(settings: Settings, languages: str, out_dir: Path, mode: list[str], target: str) -> list[str]:
    return [
        settings.audiveris_bin,
        "-batch",
        *mode,
        "-constant",
        f"org.audiveris.omr.Main.sheetStepTimeOut={settings.step_timeout_s}",
        "-constant",
        f"org.audiveris.omr.text.Language.defaultSpecification={languages}",
        "-constant",
        f"org.audiveris.omr.text.TextLine.maxFontSize={MAX_TEXT_FONT_INTERLINES}",
        "-output",
        str(out_dir),
        target,
    ]


async def _run_logged(settings: Settings, cmd: list[str], log, log_path: Path, deadline: float) -> None:
    """Run one Audiveris process, teeing its output to our stdout (Cloud
    Logging) and the job log. Raises JobError on a timeout or a failure."""
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        start_new_session=True,  # own process group, so a timeout kills the JVM too
    )
    assert proc.stdout is not None

    async def pump() -> None:
        assert proc.stdout is not None
        async for line in proc.stdout:
            sys.stdout.buffer.write(line)
            sys.stdout.flush()
            log.write(line)

    try:
        await asyncio.wait_for(asyncio.gather(pump(), proc.wait()), max(0.0, deadline - time.monotonic()))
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
    if proc.returncode != 0:
        log.flush()
        raise JobError(422, f"Audiveris failed (exit {proc.returncode})", log_tail(log_path))


def _note(log, message: str) -> None:
    line = f"omr-worker: {message}\n".encode()
    sys.stdout.buffer.write(line)
    sys.stdout.flush()
    log.write(line)


async def run_audiveris(
    settings: Settings, source: Path, out_dir: Path, languages: str
) -> tuple[list[Path], int | None]:
    """Run Audiveris in batch mode on `source`, exporting into `out_dir`.
    Returns the exported .mxl files (sorted) and how many lyric items the
    LSTM re-read corrected (None when it did not run). Raises JobError on
    failure.

    With the re-read on, Audiveris runs twice: up to its TEXTS step, then,
    after `reread_lyrics` has corrected the book's lyric text, on through
    linking and export. A failed re-read only logs; the export goes on."""
    if shutil.which(settings.audiveris_bin) is None:
        raise JobError(503, f"Audiveris executable '{settings.audiveris_bin}' not found")

    out_dir.mkdir(parents=True, exist_ok=True)
    log_path = out_dir / "audiveris.log"
    deadline = time.monotonic() + settings.job_timeout_s
    reread = settings.lyric_reread and shutil.which(settings.tesseract_bin) is not None
    fixes: int | None = None
    with open(log_path, "wb") as log:
        target = str(source)
        if reread:
            cmd = _audiveris_cmd(settings, languages, out_dir, ["-step", "TEXTS"], target)
            await _run_logged(settings, cmd, log, log_path, deadline)
            books = sorted(out_dir.glob("*.omr"))
            if books:
                target = str(books[0])
                started = time.monotonic()
                try:
                    fixes = await asyncio.to_thread(
                        reread_lyrics,
                        books[0],
                        languages,
                        settings.tesseract_bin,
                        min(REREAD_TIMEOUT_SECONDS, max(1.0, deadline - time.monotonic())),
                    )
                    _note(log, f"lyric re-read corrected {fixes} item(s) in {time.monotonic() - started:.1f} s")
                except Exception as exc:  # noqa: BLE001 - keep Audiveris's own reading
                    _note(log, f"lyric re-read failed, keeping Audiveris's text: {exc}")
        cmd = _audiveris_cmd(settings, languages, out_dir, ["-export"], target)
        await _run_logged(settings, cmd, log, log_path, deadline)
    exported = sorted(out_dir.rglob("*.mxl"))
    if not exported:
        raise JobError(422, "Audiveris finished but exported no MusicXML", log_tail(log_path))
    return exported, fixes


def reread_lyrics(book: Path, languages: str, tesseract_bin: str, timeout_s: float) -> int:
    """Re-read every lyric line of an Audiveris book (stopped after TEXTS)
    with Tesseract's LSTM engine and write the corrections into the book.
    Returns the number of lyric items corrected."""
    from PIL import Image

    with zipfile.ZipFile(book) as zf:
        infos = zf.infolist()
        data = {info.filename: zf.read(info) for info in infos}

    crops: list[tuple[str, lyric_reread.Line, int]] = []  # sheet XML, line, crop x
    with tempfile.TemporaryDirectory(prefix="reread-") as tmp:
        for name in data:
            match = _SHEET_XML.match(name)
            image_name = f"{match.group(1)}/BINARY.png" if match else ""
            if image_name not in data:
                continue
            page = Image.open(io.BytesIO(data[image_name]))
            for line in lyric_reread.lyric_lines(data[name]):
                if not any(item.kind in lyric_reread.TEXT_KINDS for item in line.items):
                    continue
                box = lyric_reread.crop_box(line, page.width, page.height)
                page.crop(box).save(Path(tmp) / f"{len(crops)}.png", dpi=(300, 300))
                crops.append((name, line, box[0]))
        if not crops:
            return 0
        listing = Path(tmp) / "lines.txt"
        listing.write_text("".join(f"{Path(tmp) / f'{k}.png'}\n" for k in range(len(crops))))
        # One run for every line, so the six language models load once.
        # OMP_THREAD_LIMIT=1: OpenMP threads only slow Tesseract down on
        # images this small.
        proc = subprocess.run(
            [tesseract_bin, str(listing), "stdout", "--oem", "1", "--psm", "7",
             "-l", languages, "-c", "tessedit_create_tsv=1"],
            capture_output=True,
            text=True,
            timeout=timeout_s,
            env={**os.environ, "OMP_THREAD_LIMIT": "1"},
        )
    if proc.returncode != 0:
        raise RuntimeError(f"tesseract exit {proc.returncode}: {proc.stderr.strip()[-300:]}")

    words = lyric_reread.parse_tsv(proc.stdout)
    edits: dict[str, list[lyric_reread.Edit]] = {}
    for k, (name, line, crop_x) in enumerate(crops, start=1):
        shifted = [lyric_reread.Word(w.text, w.conf, w.x + crop_x, w.w) for w in words.get(k, [])]
        edits.setdefault(name, []).extend(lyric_reread.align_line(line, shifted))
    total = sum(len(e) for e in edits.values())
    if total:
        rewritten = book.with_name(book.name + ".tmp")
        with zipfile.ZipFile(rewritten, "w") as zf:
            for info in infos:
                content = data[info.filename]
                if edits.get(info.filename):
                    content = lyric_reread.apply_edits(content.decode("utf-8"), edits[info.filename]).encode("utf-8")
                zf.writestr(info, content)
        os.replace(rewritten, book)
    return total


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

                    if suffix == ".pdf":
                        source, downscaled = await asyncio.to_thread(fit_pdf, source, work / "fitted.pdf")
                    else:
                        source, downscaled = await asyncio.to_thread(fit_image, source, work / "fitted")
                    if downscaled is not None:
                        print(f"omr-worker: scaled the input by {downscaled:.3f} to fit Audiveris's 20 MP limit", flush=True)

                    exported, fixes = await run_audiveris(settings, source, work / "out", languages)
                except JobError as exc:
                    return _error(exc.status, exc.message, exc.log_tail)

                elapsed = f"{time.monotonic() - started:.1f}"
                headers = {"X-Omr-Seconds": elapsed, "X-Omr-Movements": str(len(exported))}
                if fixes is not None:
                    headers["X-Omr-Lyric-Fixes"] = str(fixes)
                if downscaled is not None:
                    headers["X-Omr-Downscaled"] = f"{downscaled:.3f}"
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
