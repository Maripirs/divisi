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
whole lyric line. Then it re-reads the lyrics with Tesseract's LSTM engine
(below). With `?page=N` it cuts that one page out of the PDF and
runs it as its own one-page book, like `Backend/app/omr/paged.py`, so the
backend can transcribe a long book page by page and one bad page cannot
sink the rest.

Audiveris renders PDF pages at 300 dpi and refuses any image over 20
megapixels ("Too large image", a 422 here). So before it runs, the worker
scales down every PDF page that would render over 18 MP (pypdf scales the
page itself, so it stays a PDF and Audiveris still renders it; checked: the
Lacrymosa demo's 2976x4209 pt pages render 12400x17537 and are refused,
scaled they render 3567x5045 and run) and downscales an image over 18 MP
with Pillow, keeping the aspect ratio. Input under the cap goes to
Audiveris byte for byte.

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
`X-Omr-Lyric-Fixes` is how many lyric items the LSTM re-read corrected
(absent when it did not run).
`X-Omr-Downscaled` is the factor the input was scaled by to fit under 20
MP, e.g. `0.287` (the smallest one, if several PDF pages were scaled;
absent when nothing was).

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
| `LYRIC_REREAD` | `1` | `0` turns the LSTM lyric re-read off (one Audiveris run, as before). No rebuild needed. |
| `TESSERACT_BIN` | `tesseract` | The CLI for the re-read. If it is missing, the re-read is skipped. |

## LSTM lyric re-read

Audiveris always runs Tesseract's legacy engine on text, which misreads
lyric letters the LSTM engine gets right ("lack" for "Jack", "eav" for
"leav", "000" for the vocalise "Ooo"; a "000" is filed as a number and
never reaches a note). So with `LYRIC_REREAD` on, the worker runs
Audiveris twice:

1. `-step TEXTS`: Audiveris stops once it has read the page's text and
   saved the book (`.omr`). Each lyric line's bounds and items (text, kind,
   x span) are in the book's `sheet#N/sheet#N.xml`, and the page image in
   `sheet#N/BINARY.png`; the MusicXML has no geometry.
2. The worker crops every lyric line out of that image and reads them all
   in one `tesseract --oem 1 --psm 7` run (one line per image, the
   request's languages), then lines the LSTM words up with Audiveris's
   items by x position (`lyric_reread.py`). A group of overlapping words
   and items is corrected only when the words split at their hyphens into
   exactly as many syllables as the group has items, and a syllable only
   replaces Audiveris's text when Tesseract is confident (60 for a legacy
   reading of digits, symbols or no vowel, 80 and a similar, no shorter
   text for one that is already letters). Case-only and punctuation-only
   changes are skipped. Corrected items become syllables, so a "000" read
   as "Ooo" now reaches its note.
3. `-export` on the corrected book: Audiveris goes on from TEXTS, links
   syllables to notes and works out hyphens and melismas itself, so the
   word-to-note assignment stays Audiveris's.

A failed re-read (Tesseract error or timeout) is logged and the export
goes on with Audiveris's own text.

Measured 2026-12-31 on Lacrimosa (5 pages) and Lily Monroe (pp 1-4),
syllables found (LCS recall / precision, after the backend's staff-text
filter): Lacrimosa 80.9% / 93.9% to 84.1% / 97.6%, Lily Monroe 86.8% /
92.6% to 95.0% / 95.0%. Cost under amd64 emulation on a laptop: the
Tesseract run is 2 to 10 s a page, the second Audiveris run another 12 to
30 s; in all 18 to 38 s a page on top of 56 s (Lily page 4 back to back:
56 and 64 s off, 77 and 79 s on). The image grows by about 40 MB
compressed.

## Image

- Audiveris comes from the official release artifact
  `Audiveris-5.11.0-ubuntu24.04-x86_64.deb` (checksum pinned in the
  `Dockerfile`). It is a jpackage bundle with its own Java 25 runtime and
  the Tesseract and Leptonica native libraries, so the image needs no JDK.
  The `.deb` is unpacked rather than installed so it does not pull in
  `xdg-utils` and desktop packages.
- Debian's `tesseract-ocr` (5.5) and Pillow are only for the LSTM re-read;
  the package's own models are deleted, it uses `/opt/tessdata`.
- The launcher's fixed `-Xmx8G` is replaced with
  `-XX:MaxRAMPercentage=75`, so the heap follows the container's memory
  limit instead of overrunning it.
- `-Djava.awt.headless=true -Dsun.java2d.uiScale=1` are added to the
  launcher config. Without a fixed UI scale, Audiveris probes GTK 3 through
  JNA at startup on Linux and crashes with `UnsatisfiedLinkError` when
  `libgtk-3` is missing, which it is here on purpose.
- Tesseract language data (`tessdata` 4.1.0 "main" models, which hold both
  the legacy engine Audiveris uses and the LSTM one the re-read uses):
  `eng deu fra spa lat ita`, in `/opt/tessdata`. Without `eng` Audiveris
  still runs but silently produces no lyrics. Change the `TESSDATA_LANGS`
  build arg to trim or extend.
- All of them are loaded by default. Measured on 9 pages (2026-12-30):
  Latin lyrics went from 73% to 80% of syllables right, English from 67%
  to 70%, for about 3 s more a page. Tesseract's `script/Latin` model does
  not work: it has no legacy engine data, which Audiveris asks for, so it
  reads no lyrics at all.
- Runs as a non-root user. Each request works in its own temp dir, removed
  afterwards. Note that Cloud Run's filesystem lives in memory, so the
  upload and Audiveris's working files count against the instance's RAM.

Size: about 226 MB compressed (what the registry stores and Cloud Run
pulls), 780 MB unpacked. Tesseract and its libraries add about 75 MB of
that unpacked, Pillow about 20 MB.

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

## Deploy to Cloud Run

Needs a GCP project with billing. One-time setup, then a deploy per
change. `PROJECT` and `REGION` are placeholders.

```bash
PROJECT=divisi-omr
REGION=us-central1
# Audiveris is 5.11.0; the tag's last digit counts worker rebuilds on it.
IMAGE=$REGION-docker.pkg.dev/$PROJECT/omr/divisi-omr-worker:5.11.1

gcloud config set project $PROJECT
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
gcloud artifacts repositories create omr --repository-format=docker --location=$REGION
gcloud auth configure-docker $REGION-docker.pkg.dev

# Shared secret, also set as an env var on the Divisi backend (Render).
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create omr-worker-token --data-file=-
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

Cloud Run answers `/healthz` itself with a 404 (it reserves paths ending in
`z`), so check a deployed worker with an unauthenticated `POST /transcribe`
(expect 401) instead.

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

## Billing cutoff (backstop)

The backend's `OMR_MONTHLY_PAGE_LIMIT` (see `Backend/README.md`) is the
first line: it stops sending pages once the month's count is reached. If
that is ever bypassed (a bug, a leaked `WORKER_TOKEN`), this is the hard
stop on Google's side, following Google's [disable billing usage with
notifications](https://docs.cloud.google.com/billing/docs/how-to/disable-billing-with-notifications)
pattern: a budget publishes its status to a Pub/Sub topic, and a small
Cloud Run function (`billing-cutoff/main.py`) unlinks the project from its
billing account once `costAmount` passes `budgetAmount`.

Keep the worker in a project of its own: the cutoff stops **every** paid
service in the project, not just the worker.

```bash
PROJECT=divisi-omr
REGION=us-central1
BILLING_ACCOUNT=000000-000000-000000   # gcloud billing accounts list
TOPIC=billing-cutoff
SA=billing-cutoff@$PROJECT.iam.gserviceaccount.com

gcloud config set project $PROJECT
gcloud services enable cloudbilling.googleapis.com billingbudgets.googleapis.com \
  pubsub.googleapis.com cloudfunctions.googleapis.com run.googleapis.com \
  eventarc.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com

# 1. The topic the budget publishes to.
gcloud pubsub topics create $TOPIC

# 2. A $5 budget on this project only, alert emails at 50/90/100%, and
#    every status update sent to the topic. Thresholds only drive the
#    emails: the topic gets the current cost several times a day either way.
gcloud billing budgets create \
  --billing-account=$BILLING_ACCOUNT \
  --display-name="divisi-omr cutoff" \
  --budget-amount=5.00USD \
  --filter-projects=projects/$PROJECT \
  --threshold-rule=percent=0.50 \
  --threshold-rule=percent=0.90 \
  --threshold-rule=percent=1.00 \
  --notifications-rule-pubsub-topic=projects/$PROJECT/topics/$TOPIC

# 3. The function's own service account, allowed to unlink billing.
gcloud iam service-accounts create billing-cutoff --display-name="Billing cutoff"
# Unlinking needs resourcemanager.projects.deleteBillingAssignment on the
# project, which Project Billing Manager holds (the narrowest role that
# does). Browser adds resourcemanager.projects.get, to read whether billing
# is still on.
gcloud projects add-iam-policy-binding $PROJECT \
  --member=serviceAccount:$SA --role=roles/billing.projectManager
gcloud projects add-iam-policy-binding $PROJECT \
  --member=serviceAccount:$SA --role=roles/browser
# Google's sample grants Billing Account Administrator on the billing
# account instead. Only if the disable fails with PermissionDenied:
# gcloud billing accounts add-iam-policy-binding $BILLING_ACCOUNT \
#   --member=serviceAccount:$SA --role=roles/billing.admin

# 4. Deploy, in dry run first (logs "DRY_RUN: would disable billing").
gcloud functions deploy billing-cutoff \
  --gen2 \
  --runtime=python312 \
  --region=$REGION \
  --source=omr-worker/billing-cutoff \
  --entry-point=stop_billing \
  --trigger-topic=$TOPIC \
  --service-account=$SA \
  --trigger-service-account=$SA \
  --set-env-vars=GOOGLE_CLOUD_PROJECT=$PROJECT,DRY_RUN=1 \
  --max-instances=1
gcloud functions add-invoker-policy-binding billing-cutoff \
  --region=$REGION --member=serviceAccount:$SA
```

Test it safely with a fake over-budget message while `DRY_RUN=1`:

```bash
gcloud pubsub topics publish $TOPIC \
  --message='{"budgetDisplayName":"test","costAmount":9.99,"budgetAmount":5.0,"currencyCode":"USD"}'
gcloud functions logs read billing-cutoff --region=$REGION --limit=20
# expect: cost 9.99 against budget 5.0, then DRY_RUN: would disable billing
```

Then arm it: run step 4's deploy again with `DRY_RUN=0` in
`--set-env-vars` (all the flags, `--source` included: it defaults to the
current directory, which would upload the wrong code). Real budget
messages keep arriving on the topic, so never test with `DRY_RUN=0`: a
fake over-budget message would really cut billing.

Caveats:

- Billing data lags actual use by hours (sometimes about a day), so spend
  can run past the budget before the message that trips the cutoff
  arrives. The $5 budget is deliberately far below what would hurt.
- Cost here is after credits (the budget default), so usage inside the
  free tier counts as $0.
- Disabling billing stops every paid service in the project at once: the
  worker, Artifact Registry, Secret Manager. Google warns that a project
  left without billing can lose resources; the worker image can be
  rebuilt and the token secret recreated, so nothing here is irreplaceable.
- Re-enabling is manual: `gcloud billing projects link $PROJECT
  --billing-account=$BILLING_ACCOUNT`, after finding out why spend ran
  away. The budget carries on into the next month by itself.
- The function itself runs within the free tier (a few invocations a
  day).

Local test (Billing API mocked):

```bash
cd omr-worker/billing-cutoff
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt pytest
.venv/bin/pytest -q
```
