# Divisi OMR worker

A small container that turns a scanned score (PDF or a page image) into
MusicXML with [Audiveris](https://github.com/Audiveris/audiveris) 5.11.0,
meant for Google Cloud Run. Render's free tier (512 MB RAM) is too small
for Audiveris, so the Divisi backend POSTs scans here (when its
`OMR_WORKER_URL` is set) instead of running Audiveris itself.

It runs Audiveris the same way the backend does
(`Backend/app/omr/audiveris.py`): `-batch -export` with the per-step
timeout raised to 1800 s, because Audiveris's default 120 s is too tight on
real choral PDFs. It also raises Audiveris's maximum text font size from 5
to 8 interlines: Tesseract gives a lone melisma "_" at the start of a
system a font over 5 interlines, and Audiveris then dropped that system's
whole lyric line. With `?page=N` it cuts that one page out of the PDF and
runs it as its own one-page book, like `Backend/app/omr/paged.py`, so the
backend can transcribe a long book page by page and one bad page cannot
sink the rest.

## API

All `POST` requests need the header `X-Worker-Token: <WORKER_TOKEN>`.

| Request | Response |
| --- | --- |
| `GET /healthz` | `200 ok` |
| `POST /transcribe` with multipart field `file` (`.pdf`, `.png`, `.jpg`, `.tif`, `.bmp`) | `200`, body is compressed MusicXML (`.mxl`), `Content-Type: application/vnd.recordare.musicxml` |
| same, optional `?page=N` (1-based) | only that page of the PDF |
| same, optional `?lang=eng+lat` | Tesseract languages for lyric OCR (default `OCR_LANGUAGES`) |

If Audiveris splits the book into several movements, the response is
instead `application/zip` holding one `.mxl` per movement.
`X-Omr-Movements` gives the count and `X-Omr-Seconds` the run time.

Errors are JSON, `{"error": "...", "log_tail": "..."}`, where `log_tail` is
the end of the Audiveris log when Audiveris ran:

| Status | Meaning |
| --- | --- |
| 400 | bad `page`/`lang`, unsupported file type, missing `file`, unreadable PDF |
| 401 | missing or wrong `X-Worker-Token` |
| 413 | upload over `MAX_UPLOAD_MB` |
| 422 | Audiveris failed or exported nothing (see `log_tail`) |
| 503 | already transcribing (one job per instance), or Audiveris missing |
| 504 | the run passed `JOB_TIMEOUT_SECONDS` and was killed |

Example:

```bash
curl -fsS -X POST "$URL/transcribe?page=1" \
  -H "X-Worker-Token: $WORKER_TOKEN" \
  -F file=@score.pdf -o score.mxl
```

## Configuration

| Env var | Default | |
| --- | --- | --- |
| `WORKER_TOKEN` | none | Shared secret. The server refuses to start without it. |
| `ALLOW_NO_TOKEN` | unset | `1` skips the token check. Local dev only. |
| `AUDIVERIS_STEP_TIMEOUT_SECONDS` | `1800` | Audiveris `sheetStepTimeOut`. |
| `JOB_TIMEOUT_SECONDS` | `3300` | Wall clock cap per run, under Cloud Run's 3600 s request timeout. |
| `MAX_UPLOAD_MB` | `30` | Cloud Run caps HTTP/1 request bodies at 32 MiB. |
| `OCR_LANGUAGES` | `eng+lat+deu+fra+spa+ita` | Default lyric OCR languages, `+`-joined. Every language must be in the image, so set this to match if you trim `TESSDATA_LANGS`. |

## Image

- Audiveris comes from the official release artifact
  `Audiveris-5.11.0-ubuntu24.04-x86_64.deb` (checksum pinned in the
  `Dockerfile`). It is a jpackage bundle with its own Java 25 runtime and
  the Tesseract and Leptonica native libraries, so the image needs no JDK
  and no system Tesseract. The `.deb` is unpacked rather than installed so
  it does not pull in `xdg-utils` and desktop packages.
- The launcher's fixed `-Xmx8G` is replaced with
  `-XX:MaxRAMPercentage=75`, so the heap follows the container's memory
  limit instead of overrunning it.
- `-Djava.awt.headless=true -Dsun.java2d.uiScale=1` are added to the
  launcher config. Without a fixed UI scale, Audiveris probes GTK 3 through
  JNA at startup on Linux and crashes with `UnsatisfiedLinkError` when
  `libgtk-3` is missing, which it is here on purpose.
- Tesseract language data (`tessdata` 4.1.0 "main" models, which include
  the legacy engine): `eng deu fra spa lat ita`, in `/opt/tessdata`. Without
  `eng` Audiveris still runs but silently produces no lyrics. Change the
  `TESSDATA_LANGS` build arg to trim or extend.
- All of them are loaded by default. Measured on 9 pages (2026-12-30):
  Latin lyrics went from 73% to 80% of syllables right, English from 67%
  to 70%, for about 3 s more a page. Tesseract's `script/Latin` model does
  not work: it has no legacy engine data, which Audiveris asks for, so it
  reads no lyrics at all.
- Runs as a non-root user. Each request works in its own temp dir, removed
  afterwards. Note that Cloud Run's filesystem lives in memory, so the
  upload and Audiveris's working files count against the instance's RAM.

Size: about 190 MB compressed (what the registry stores and Cloud Run
pulls), 640 MB unpacked.

Measured locally (Docker on Apple Silicon, amd64 under emulation, capped
at `--memory 4g --cpus 2`): a one-page, two-part, four-bar test score
came back as MusicXML in about 50 s with every pitch and lyric correct,
peak container memory about 840 MiB. Native amd64 on Cloud Run should be
noticeably faster; real choral pages take minutes.

The `.deb` is amd64 only, which is also what Cloud Run runs, so always
build with `--platform linux/amd64` (slow under emulation on Apple Silicon,
fine for a check).

## Local

```bash
cd omr-worker
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt pytest httpx
.venv/bin/pytest -q   # HTTP layer, Audiveris mocked

docker build --platform linux/amd64 -t divisi-omr-worker .
docker run --rm -p 8080:8080 -e WORKER_TOKEN=dev divisi-omr-worker
curl localhost:8080/healthz
curl -fsS -X POST localhost:8080/transcribe -H "X-Worker-Token: dev" \
  -F file=@some-score.pdf -o out.mxl
```

## Deploy to Cloud Run (not done yet)

Needs a GCP project with billing. One-time setup, then a deploy per
change. `PROJECT` and `REGION` are placeholders.

```bash
PROJECT=divisi-omr
REGION=us-central1
IMAGE=$REGION-docker.pkg.dev/$PROJECT/omr/divisi-omr-worker:5.11.0

gcloud config set project $PROJECT
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
gcloud artifacts repositories create omr --repository-format=docker --location=$REGION
gcloud auth configure-docker $REGION-docker.pkg.dev

# Shared secret, also set as an env var on the Divisi backend (Render).
openssl rand -hex 32 | gcloud secrets create omr-worker-token --data-file=-
gcloud secrets add-iam-policy-binding omr-worker-token \
  --member="serviceAccount:$(gcloud projects describe $PROJECT --format='value(projectNumber)')-compute@developer.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor

docker build --platform linux/amd64 -t $IMAGE omr-worker/
docker push $IMAGE

gcloud run deploy divisi-omr-worker \
  --image $IMAGE \
  --region $REGION \
  --allow-unauthenticated \
  --set-secrets WORKER_TOKEN=omr-worker-token:latest \
  --concurrency 1 \
  --memory 4Gi \
  --cpu 2 \
  --timeout 3600 \
  --min-instances 0 \
  --max-instances 2
```

Then point the backend at it: on Render, set `OMR_WORKER_URL` to the
service URL (`gcloud run services describe divisi-omr-worker --region
$REGION --format='value(status.url)'`) and `OMR_WORKER_TOKEN` to the same
secret (`gcloud secrets versions access latest --secret omr-worker-token`).
The backend client is `Backend/app/omr/worker.py`: it always sends a
multi-page PDF one page at a time (the backend splits it, so `?page` is
not used), retries once on 503 or a connection error, and fails the job
on 401. Its other settings are in `Backend/README.md`'s OMR section.

Why these flags:

- `--concurrency 1`: Audiveris needs gigabytes of heap per run; one job per
  instance. The app also refuses a second concurrent request with 503.
- `--memory 4Gi --cpu 2`: headroom for multi-page choral scans. The JVM
  takes 75% of the limit as max heap.
- `--timeout 3600`: Cloud Run's maximum. The app kills Audiveris at
  `JOB_TIMEOUT_SECONDS` (3300) so the caller gets a JSON 504 with the log
  instead of a dropped connection. For long books, call with `?page=N` per
  page rather than sending the whole PDF.
- `--min-instances 0 --max-instances 2`: scales to zero when idle (cost
  only while transcribing), and caps spend. Expect a cold start of several
  seconds on the first request.
- `--allow-unauthenticated` plus `X-Worker-Token`: keeps the backend's
  client simple (no Google ID tokens). Alternatively drop it, use
  `--no-allow-unauthenticated`, and have the backend send a Google-signed
  ID token as well.
- Request bodies over 32 MiB are rejected by Cloud Run on HTTP/1; split
  larger PDFs on the backend before sending.
