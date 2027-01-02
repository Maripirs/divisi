# Divisi Backend

FastAPI service backing the Divisi web app. See the root `PLAN.md` for
current status. What it does:

1. **Accounts + groups** — individual and group (e.g. choir) accounts, groups
   distributing reviewed piece versions to members, homework, responsibilities,
   weekly notes, per-page visibility settings, account security (password reset,
   Google OAuth scaffold).
2. **Annotations + markup** — private per-user score annotations with optional
   peer sharing; personal freehand PDF pen/stamp marks.
3. **Guest access** — a group's `join_code` resolves (no login) to its
   distributed pieces and enabled pages, via `/guest/*`.
4. **Rendering** — a `PieceVersion`'s MIDI into per-voice-part audio stems (via
   FluidSynth) plus multi-part MusicXML, cached per version. The current
   frontend actually synthesizes client-side and does not wire this up, but
   the pipeline and manifest endpoint exist.
5. **OMR**: scanned PDF to MusicXML/MIDI via Audiveris, the sole engine.
   Verified end-to-end on macOS against a real 4-part choral scan (Audiveris
   correctly recovers per-part structure and lyrics); see "OMR engines" below
   for the local install recipe and the Cloud Run worker. The in-app OMR
   editor is still on the `omr-editor` branch; see the root `PLAN.md`.

Uploaded files go to **Neon Object Storage** (S3-compatible, `uploads` bucket)
when the `AWS_*` env vars are set, and fall back to local disk otherwise; the
render cache and OMR scratch are always local (and ephemeral on Render). See
`app/storage/files.py`.

Rendering shells out to the `fluidsynth` binary (not just the `mido` Python package) —
install it locally with `brew install fluid-synth` (macOS) or `apt install fluidsynth`
(Debian/Ubuntu); the Docker image installs it automatically.

## OMR engines

Audiveris is not a Python dependency (`pyproject.toml`): it's an external CLI
the wrapper `shutil.which()`es and shells out to, same pattern as `fluidsynth`.
Install path verified on macOS (arm64):

**Audiveris** (multi-page PDFs, correct per-part structure, OCR'd lyrics):
1. Download the latest `Audiveris-<version>-macosx-<arch>.dmg` from
   [GitHub releases](https://github.com/Audiveris/audiveris/releases/latest)
   (ships its own bundled JRE — no separate JDK install needed) and drag
   `Audiveris.app` into `/Applications`.
2. Clear the quarantine flag (it's unsigned) and put its CLI on `PATH`:
   ```bash
   xattr -dr com.apple.quarantine /Applications/Audiveris.app
   ln -s /Applications/Audiveris.app/Contents/MacOS/Audiveris /opt/homebrew/bin/audiveris
   ```
3. Install Tesseract's English language data — without this, the `TEXTS`
   step runs but silently produces zero lyrics (no error, no warning beyond
   a one-line "collection of supported languages is empty" log):
   ```bash
   mkdir -p ~/Library/Application\ Support/AudiverisLtd/audiveris/tessdata
   curl -sL -o ~/Library/Application\ Support/AudiverisLtd/audiveris/tessdata/eng.traineddata \
     https://github.com/tesseract-ocr/tessdata/raw/main/eng.traineddata
   ```
4. The 120s-per-step default (`sheetStepTimeOut`) is too tight for real
   scores — the app already passes `audiveris_step_timeout_seconds` (1800s
   default, see `app/core/config.py`) on every run, no manual flag needed.

**Remote worker (Cloud Run).** Render's free tier (512 MB RAM) can't run
Audiveris, so in prod the backend sends scans to the worker in
`omr-worker/` (see its README) instead of a local binary:

| Env var | Default | |
| --- | --- | --- |
| `OMR_WORKER_URL` | unset | The worker's base URL, e.g. `https://divisi-omr-worker-xxxx.run.app`. Unset, the local `audiveris` binary is used. |
| `OMR_WORKER_TOKEN` | unset | Sent as `X-Worker-Token`; must match the worker's `WORKER_TOKEN`. |
| `OMR_WORKER_TIMEOUT_SECONDS` | `3660` | Per-page read timeout, just past the worker's own 3300 s cap. |
| `OMR_WORKER_MAX_UPLOAD_MB` | `30` | Checked before sending; matches the worker's cap. |
| `OMR_WORKER_RETRY_DELAY_SECONDS` | `15` | Pause before the one retry on 503 busy or a connection error. |
| `OMR_MONTHLY_PAGE_LIMIT` | `1500` | Pages sent to the worker per calendar month (UTC). Only applies with `OMR_WORKER_URL` set. `0` pauses score reading; set a large number to lift the cap. |

With the worker set, a multi-page PDF is always run page by page
(`app/omr/paged.py` splits it, one request per page), which keeps each
upload under Cloud Run's 32 MiB request limit and drives the job's
`pages_done` / `pages_total` progress. A worker error lands in the page's
`pages/pNN/audiveris.log` and the job's `error_message` with the Audiveris
log tail; a bad token or an unreachable worker fails the whole job at once.
See `app/omr/worker.py`.

**Monthly page cap.** The worker bills per page read (about 50 s a page
at 2 vCPU / 4 GiB; Cloud Run's free tier covers roughly 1,800 a month), so
`OMR_MONTHLY_PAGE_LIMIT` caps the pages sent to it. They are counted from
the `omr_worker_usage` ledger: the worker client (`app/omr/worker.py`)
writes a row (job id, kind `page` / `single` / `rerun`, pages) for every
request the worker took to Audiveris, failed and timed-out ones and page
reruns included, but not a 503 busy, any other 4xx or a request that never
connected. Rows are never deleted, so deleting a piece or a job gives no
pages back. This month (UTC) is the sum of the ledger, plus the pages a
pending or running job hasn't sent yet (its `pages_total` minus its own
rows, so a page is never counted twice; a job idle for 3 hours stops
reserving). `POST /omr/jobs` refuses a PDF whose pages would go over with
a 429 ("Monthly score-reading limit reached. It resets on the 1st."), and
so do `POST /omr/quota/check` (the same test, nothing saved, which "New
piece from PDF" calls before it creates the piece) and a page rerun once
the cap is reached; the runner checks again before every page, so jobs
admitted together stop at the cap and fail with the same message. A local
`audiveris` is neither recorded nor capped. See `app/omr/quota.py`. The
Google Cloud billing cutoff in `omr-worker/README.md` is the backstop if
this is ever bypassed.

## Local dev

```bash
cp .env.example .env          # adjust if needed
docker compose up --build     # starts postgres + api on :8000
curl localhost:8000/health    # {"status": "ok"}
```

Without Docker, against a local Postgres:

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
alembic upgrade head
uvicorn app.main:app --reload
```

> **The committed `.env` points `DATABASE_URL` at the live production Neon
> database** (see the comment at the top of `.env`), so a bare
> `alembic upgrade head` here runs against production. Before any local
> `alembic` command, either use `docker compose up` (it ignores `.env` and
> hard-codes a local `postgres` container) or point `.env`'s `DATABASE_URL`
> at a throwaway DB. See "Migrations" below for why this specifically
> breaks deploys.

## Migrations

```bash
alembic revision --autogenerate -m "message"
alembic upgrade head
```

### Never run `alembic upgrade` / `downgrade` / `stamp` against production from a feature branch

The Render deploy's start command is `alembic upgrade head` against the
production DB, run from **`main`'s** migration files. Alembic reads the
current revision id out of the DB's `alembic_version` table and looks for a
matching file in the checked-out code. If production is stamped at a
revision whose file exists only on an unmerged branch, `main`'s deploy
aborts with `Can't locate revision identified by '<id>'`, `uvicorn` never
starts, and Render crash-loops the container — the whole backend goes
down (this happened 2026-08-31, see `PLAN_HISTORY.md`'s Backend Log).

Rules:
- Do local schema work against a local / disposable DB, never the
  production connection string. `docker compose up` is always safe.
- A new migration file reaches production **only by merging to `main`**,
  never by running `alembic upgrade` locally while `.env` points at prod.
- Keep the migration graph linear and forward-only: don't `downgrade`
  production to "un-apply" a branch's migration — that leaves the schema
  changed while `alembic_version` says otherwise, and the branch's own
  deploy will then fail re-applying it.

**Recovery if it happens again** (backend crash-looping, logs show
`Can't locate revision identified by '<id>'`):
1. `render logs --resources <service-id>` to confirm the offending id.
2. Find that revision's file on whatever branch it lives on and read its
   `down_revision`.
3. Either cherry-pick the migration file(s) onto `main` and let it deploy
   (preferred — no schema drift, the DB already matches), **or** if the
   migration's DDL was never actually applied, stamp the DB back:
   `UPDATE alembic_version SET version_num = '<down_revision>';`
4. Check `\d <changed_table>` against the migration body to know which of
   those two you're in.

## Tests

Black-box, API-level, in `tests/`. Run with `.venv/bin/python -m pytest`
(config in `pytest.ini`: quiet, `testpaths = tests`, `-n auto`).

The full suite runs in roughly 30 to 60 seconds. It used to take ~7.5
minutes; almost all of that was bcrypt password hashing at the production
cost factor, run hundreds of times (most tests register and log in a few
users just to assert a permission check). The root `conftest.py` sets
`BCRYPT_ROUNDS=4` for the test session before `app` is imported, which
drops the per-hash cost ~240x with no behaviour change (bcrypt reads the
cost from the stored hash on verify). Production uses the default 12; see
`bcrypt_rounds` in `app/core/config.py`.

`-n auto` runs the suite across CPU cores via `pytest-xdist`. Each test
gets its own in-memory SQLite engine (see `tests/conftest.py`), so this is
safe. Pass `-p no:xdist` to run serially when debugging.

Tests that shell out to the `fluidsynth` binary (the audio-rendering
pipeline) are marked `@pytest.mark.integration`. Run everything by default, or
`.venv/bin/python -m pytest -m "not integration"` on a host without
`fluidsynth`.

OMR tests force `shutil.which` to report the engine missing where that
matters, so they pass regardless of whether Audiveris happens to be
installed locally.

CI (`.github/workflows/backend-ci.yml`) runs the full suite, including the
`integration` tests, on any change under `Backend/`.

## Deployment

Live at **https://divisi.onrender.com** (Render free web service, deploys
`Dockerfile` via the repo-root `render.yaml`; Postgres is Neon, set
`DATABASE_URL` manually). The Docker `CMD` runs `alembic upgrade head` before
`uvicorn`, so migrations apply on deploy — which also means a migration graph
mismatch between `main` and the production DB takes the whole service down
(see "Never run `alembic ...` against production from a feature branch" under
Migrations). Render's free plan has no persistent disk — durable uploads must
go to Neon Object Storage via the `AWS_*` env vars (see `render.yaml` and
`app/storage/files.py`). Free tier also has no pre-deploy step, so the
migration runs inside the web container: a failed migration is a failed boot,
not a blocked deploy.

## Superadmin

`/admin` (create and delete groups, assign their admins, answer group
requests) is open to accounts with `users.is_superadmin` set. No API can set
it, only SQL:

```sql
UPDATE users SET is_superadmin = true WHERE email = 'you@example.com';
```

Emails are stored lowercase. Never flag the demo group's admin account.

## Local test accounts

Against the local dev Postgres (not production — see `mariapazmaluenda@gmail.com`'s
real account and its live San Francisco City Chorus group for that):

| Email | Password | Role | Group |
| --- | --- | --- | --- |
| `test@example.com` | `testpass123` | admin | Test Choir |
| `alex@example.com` | *(unset — reset via `/auth/forgot-password` if needed)* | member | Test Choir |

`test@example.com`'s password was reset 2026-08-28 via the real forgot-password flow
(the dev server logs the reset link instead of emailing it — see `auth.py`'s
`forgot_password`), since the original wasn't recoverable from its bcrypt hash.
