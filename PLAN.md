# Divisi plan

Divisi is a choir-practice web app: synced audio and notation playback, PDF
markup, groups, homework, responsibilities, carpool and guest join links.
Backend is FastAPI/Postgres (Render + Neon); frontend is SvelteKit
(Cloudflare Workers). The iOS app is paused, recoverable from tag
`pre-cleanup-audit-20260914`; keep pure-algorithm code platform-free.

**Current milestone:** PDF to score (M1), waiting on a real scan. M7, M8 and M9
approved 2027-01-02.

## Handoff

- State on 2027-01-02: M7, M8, M9, the demo group changes and the rate limits
  are all live. Code on prod is `d29d271` (backend and frontend); any later
  commit on local `main` only touches this file and isn't pushed yet.
- Next, offered to the owner and not answered yet: three small fixes from the
  Backlog. (1) Home lists a removed page's homework and responsibilities for
  admins. (2) Custom pages can't be reordered. (3) The `carpool_events.group_id`
  foreign key migration: look for orphan rows on prod before adding it, and
  check it from scratch on a throwaway Postgres. After those: Sing timing on
  the piece page (M3), then the shared `ui/` primitives (M4).
- Rate limits (`Backend/app/core/rate_limit.py`): per visitor. The frontend
  server sends the visitor's address with a shared secret, `CLIENT_IP_SECRET`,
  set on both Render and the Cloudflare Worker; to rotate it, change both. It
  is added in `handleFetch` (`Frontend/src/hooks.server.ts`), so server code
  must call the backend with SvelteKit's `fetch`, never the global one. Per
  minute: 300 guest, 20 guest password, 10 login or register; group requests 5
  per 10 minutes. People on one Wi-Fi share these, so raise the login limit
  before a whole choir registers at once.
- Demo group (`DEMOSATB`, `Backend/app/services/demo.py`): dates are worked out
  on read, so homework and rehearsals are always upcoming and the two weekly
  notes are one and two weeks old. Sign-ups on Responsibilities stay in the
  visitor's page and the server refuses to save them. Not covered: Carpool (if
  turned on there) and Sign-up or Poll blocks, which would still save.
- M1 shipped 2026-12-31: backend `0dd3fd7` live on Render (migration
  `d4a8c2e6f1b3` ran on prod Neon), `OMR_WORKER_URL` and `OMR_WORKER_TOKEN`
  set on Render (via the Render API with the CLI's key; the CLI can't set
  env vars, and a change needs a manual redeploy), frontend deployed to
  Cloudflare. `OMR_MONTHLY_PAGE_LIMIT` is unset (default 1500). Next: a
  real multi-page scan on prod.
- Google Cloud is set up (2026-12-31), in the shared project
  `divisi-506916` (it also holds the carpool Maps key; owner's choice).
  Worker live at https://divisi-omr-worker-508995633108.us-central1.run.app
  (image `omr/divisi-omr-worker:5.11.1`, secret `omr-worker-token`); smoke
  page 200 in 43 s. Billing cutoff `billing-cutoff` is armed (DRY_RUN=0;
  never publish a test message now); its $5 budget "divisi-omr cutoff" is
  filtered to the worker's services so Maps spend can't trip it, but a
  trip still stops Maps too. gcloud is the Homebrew cask (the old
  `~/Documents` SDK was iCloud-offloaded and hung). Audiveris's 20 MP page
  limit (it rendered the Lacrymosa demo's 4x A4 pages at 300 dpi and
  answered 422) is handled: the worker scales oversized PDF pages and
  images under 18 MP first (`X-Omr-Downscaled`, image `:5.11.1`).
- OMR cost guard: `app/omr/quota.py`, ledger rows written in
  `app/omr/worker.py` per request the worker actually received; applies
  only with `OMR_WORKER_URL` set; `OMR_MONTHLY_PAGE_LIMIT=0` pauses score
  reading. Known gap: "New piece from PDF" still leaves a PDF-only piece
  when the job fails for a reason other than the cap.
- M1 state: every OMR result is cleaned (`app/omr/cleanup.py`: staff text
  filter, link parts, snap clefs, `GET /omr/jobs/{id}/cleanup-report`).
  The e2e is `Frontend/e2e/omr-flow.spec.ts` (fake worker, local only, see
  `e2e/README.md`; rebuild the api image with `--build` first); it passed
  on 2026-12-31 with everything above on `main`. `omr-editor` is deleted (tip was
  `ab15409`). Known gap: after Save draft, renumbered bars can shift the
  low-confidence jumps on a later visit. The LSTM lyric re-read is in
  (46a8a30, `LYRIC_REREAD`, default on; image rebuilt); once deployed,
  compare `X-Omr-Seconds` with it on and off on Cloud Run. Next: the
  shipping order above, then a real scan on prod.
- Lyric OCR numbers come from `Backend/local_scripts/compare_lyric_ocr.py`
  (gitignored) against the local worker (Lily Monroe pages:
  `lily=1:1-13,2:14-26,3:27-39,4:40-52`). Its numbers are raw worker
  output; the staff-text filter runs later, in `clean_score`, so apply
  `strip_staff_text` to the outputs first (scratch wrapper) to compare
  with the numbers in the lyric OCR task.
- Mac "out of tune" is fixed: the `<audio>` bridge drifted once Sing opened
  the mic, so computers now play direct (Settings > Advanced > Audio route:
  Auto). Sing's Visual delay defaults to 0 ms direct, -300 ms bridge; the
  owner is still tuning the Mac value.
- Open bug, not reproduced: the performance view "won't let me scroll
  properly". Wheel scroll worked in Chromium and WebKit, PDF and Score. Ask
  what goes wrong (snaps back, jumps a page, no movement; trackpad or touch)
  before changing anything.
- Prod data: group "TesteosChilensis" with the 4 Requiem pieces. Local dev
  has the owner's account, the same group and an "Ensayo" set list. Check
  local vs prod data before chasing "wrong note" reports.
- Dev tools: `Frontend/scripts/audio-probe.py` (with `?probe=1`) and
  `scripts/chord-compare.py`.

## Shipped

- Backend: auth (password reset, Google OAuth), groups, pieces/versions/review, annotations, guest links and privacy, homework, responsibilities, PDF markup and cue points, anonymous participants, demo Preview Admin, carpool, PDF lyric generation.
- Frontend: app shell on the real backend, uploads, group settings, Responsibilities, Weekly Notes, Spanish, PDF markup, audio-source picker, guest reconnect, carpool UI, chord-based divisi auto-split, "Generate lyrics from PDF".
- Ambiguous voice-part gate (review confirm and Tracks-tab upload); `assignVoiceParts` numbering; pickup measures in the piece-view converter.
- Season reset and admin piece archive.
- Set lists, performance view (`/perform/[id]`, pedal, offline), drawing on the engraved score.
- Group nicknames and clean URLs (`$lib/cleanUrls.ts`).
- Piece Notes hidden behind `PIECE_NOTES_VISIBLE` (code kept).
- notation-engine is the only renderer; OSMD removed from `main`.
- Practice Step mode (note by note, follows the drawer voice).
- Sing mode: the sing game as the piece page's third mode, mic tracker, YIN, note scorer, practice loop.
- Review & edit page editor, steps 1-5: note edits, clef/key, bar insert/delete with the PDF following, audition on tap, Save draft, Approve.

## Milestones

### M1 PDF to score [~]

An admin uploads a scanned PDF and ends up in Review & edit
(`Frontend/src/routes/piece/[id]/review/`) on a draft MusicXML to correct,
with no per-piece scripts.

SFCC pieces were converted by per-piece scripts. Those now live in the
gitignored `Backend/local_scripts/` (with their `reviews/` manifests and
frozen OMR files). The reusable steps are tested modules: `Backend/app/scoreimport/`
(`musicxml`, `measures`, `parts`, `lyrics`, `manifest`, `staffs`, `vision_ocr`)
and `app/lyrics/reviewed.py` plus `parse_syllables` in `app/lyrics/text.py`.
The generic `Backend/scripts/` are thin CLIs over them.

Backend OMR on `main`: `Backend/app/omr/` (`audiveris.py`, `worker.py`,
`paged.py`, `pipeline.py`), `app/jobs/omr_jobs.py`, `app/api/routes/omr.py`
(`/omr/jobs`, `GET /omr/jobs/{id}` with `status`, `pages_done`, `pages_total`,
`needs_review`, `musicxml_url`, `report_url`, `error_message`; import, paged
report, page rerun). A job started against a piece writes its working draft.
`omr-worker/` is the Cloud Run Audiveris service. Frontend on `main`: the
job store `lib/stores/omrJobs.svelte.ts` (rules in `lib/omr/jobState.ts`),
`OmrJobAlerts.svelte` in `AppHeader`, proxies `routes/api/omr/jobs/`, the
`generateTrackFromPdf` / `newPieceFromPdf` actions. The `omr-editor` branch
is deleted (tip `ab15409`); its OSMD editor and the paged-report and
page-rerun proxies were left behind. Board feedback: the failure modes (unclean scans,
British rests, tenor bass/tenor clef, page-to-page divisi splits) are
PlayScore's too; the in-app correction editor is the differentiator.

Baseline (2026-12-29, Thor and Lily Monroe vs reviewed scores, after linking
and clef snap): sung notes 85 to 97% right on pitch and onset, piano 83 to
98%, lyrics 55 to 85%. Audiveris stays the engine; we own the structure layer
and lyrics.

**The flow (decided 2026-12-29), every step from request to publish:**
1. Request, two entry points, admin only: "Generate score from PDF" on an
   existing track that has a PDF (track edit panel), and "New piece from PDF"
   on the Tracks tab (creates the piece, attaches the PDF, starts the job).
2. Run: worker page by page, then `link_parts` and `snap_clefs`, then save as
   the piece's working draft with the OMR draft kind and the link/clef report.
3. Wait: the track card shows "Reading page N of M" (poll `GET /omr/jobs/{id}`),
   an alert when done or failed (with retry), a draft that blocks a second job.
4. Review: "Review" opens Review & edit with the PDF beside the score; systems
   the linker flagged low confidence are listed first; a Discard draft action.
5. Approve: the existing Approve publishes the draft as the live version.

**Acceptance criteria:**
- [ ] An admin uploads a multi-page scanned PDF and lands in Review & edit on a working draft, no script run
- [ ] Steps common to the SFCC scripts (Audiveris merge, condensed SA/TB to SATB expansion, per-voice lyric strip OCR, divisi splits) run as tested backend code
- [x] Backend pytest and frontend `npm run check` / `test` / `build` green (2026-12-31; check has 3 old warnings)
- [x] Any new migration verified from scratch against docker compose Postgres, never against the prod `.env` (`d4a8c2e6f1b3`, upgrade, downgrade, upgrade, 2026-12-31)

**Tasks (Claude):**
- [x] Per-piece scripts moved out of git into gitignored Backend/local_scripts/
- [x] Survey the scripts and list the repeated steps and their inputs
- [x] Turn the repeated steps into backend modules with tests (Lacrymosa demo or tiny made-up MusicXML, never `Backend/fixtures/SFCC` or lyric_runs)
- [x] Bring 74e408a and 6f7db89 (oemer removal, object-storage fix, paged finalize) over by cherry-pick or port, not a merge; the job writes the working draft (f97d82c; draft import on a piece job was already on main)
- [~] Audiveris on Google Cloud Run (decided 2026-12-29; Render free has 512 MB RAM): image and HTTP worker done in `omr-worker/` (local Docker verified); backend client done (`app/omr/worker.py`, `OMR_WORKER_URL` / `OMR_WORKER_TOKEN`, page by page, worker HTTP mocked in `tests/test_omr_worker.py`); worker deployed and wired into Render 2026-12-31; left: a real scan on prod
- [x] Part linking across pages: raw Audiveris names parts from each system's label, so one voice splits into several parts (Thor 9 parts for 7, Lily Monroe 14 for 4, The Fountain pairs wrong). Merge by staff position in the system and clef, not label. `app/scoreimport/linking.py` (`link_parts`): every system's printed staves (`staff-details print-object`) map onto the fullest system's lanes; condensed SA/TB staves split onto their voices. Thor 5 parts, Lily Monroe 4, The Fountain 4 (SA/TB systems split), every system on the right voice. Not wired into the OMR job yet
- [x] Clef snap: fix voice clefs to the piece's SATB layout (Thor's tenor read as treble on some systems, treble 8vb on others). `app/scoreimport/clefs.py` (`snap_clefs`): under a missed 8vb Audiveris writes pitch an octave above sounding, so those systems also move down an octave when that fits the part's range; mid-system clef changes are kept
- [x] Lyric OCR off macOS: Tesseract in the worker, six languages, then an LSTM re-read of Audiveris's lyric lines (46a8a30; `omr-worker/lyric_reread.py`, `LYRIC_REREAD=0` turns it off). Audiveris runs to TEXTS, the worker re-reads each lyric line's crop of the book's `BINARY.png` with `tesseract --oem 1`, fixes item text where the words line up by x and syllable count, then Audiveris links and exports. Syllables found (LCS recall / precision, after the staff-text filter): Lacrimosa 80.9% / 93.9% to 84.1% / 97.6%, Lily Monroe pp 1-4 86.8% / 92.6% to 95.0% / 95.0% ("Jack", "leav", "ling", "truth", "vi", "ju", "sur", and vocalise "Ooo" now reaching its notes). Cost under emulation: 18 to 38 s more a page on 56 s; image +40 MB compressed. Left, not misreads: syllables Audiveris never segments as words (Lacrimosa "la" opening each line, "e", "mi", "A-men"; "nae" for "na e"), a few "Ooo"s on Lily p3. Another OCR engine can't add those, so Google Vision is not worth a run now. Earlier fixes: `TextLine.maxFontSize=8` (c76c7bb), staff text dropped in `clean_score` (1cc3301)
- [x] Job progress per page: Audiveris takes 45 to 55 s a page on a laptop (15 min for 16 pages). Backend done: `GET /omr/jobs/{id}` has `pages_done` / `pages_total` (0 of N from the start of a paged run), and the paged report and partial merge are readable mid-run; the frontend readout is the Frontend task below
- [x] Job pipeline: call `link_parts` + `snap_clefs` after the paged merge, store their reports with the job, OMR draft kind on the working draft. `app/omr/cleanup.py` (`clean_score`) runs on the final score of every job (paged or single run, local or worker) and on a page re-run, rewrites `score.musicxml` and `score.mid` from the cleaned score, keeps `score.raw.musicxml`, and writes `cleanup-report.json`, served at `GET /omr/jobs/{id}/cleanup-report` (`cleanup_report_url` on the job). Low-confidence systems (`LinkReport.uncertain`) or a cleanup error set `needs_review`; a failure keeps the raw score as the draft. The draft was already `DraftKind.omr`
- [x] OCR language: the worker loads every shipped language by default (`eng+lat+deu+fra+spa+ita`), so no per-piece `?lang=` is needed. On 9 pages, Latin lyrics 73% to 80% of syllables, English 67% to 70%, about 3 s more a page; the `script/Latin` model reads nothing under Audiveris's legacy engine
- [x] Frontend step 1: "Generate score from PDF" in the track edit panel, "New piece from PDF" on the Tracks tab (PDF-only piece, published, then the job). The action refuses while a job runs or a draft waits (the Backend would replace the draft)
- [x] Frontend step 3: the card polls `GET /omr/jobs/{id}` every 8 s ("Reading page N of M", then "Putting the score together"), shows a failure with Try again, and links to Review & edit once the draft lands. Header alert from `GET /omr/jobs`, newest job per piece, 7 days. Proxies under `/api/omr/` (an `/omr` segment could clash with a group nickname). Checked on local dev with the engine missing (fast fail, retry) and a mocked poll
- [x] Frontend step 4: the OMR draft is now the cleaned MusicXML (was the derived MIDI, which Review & edit can't open; MIDI only as a fallback), `has_lyrics` from the score, `pending_draft_kind` on library entries. Review & edit shows an OMR hint and the cleanup report's low-confidence systems (proxy `/api/omr/jobs/{id}/cleanup-report`, `lib/omr/cleanupReport.ts`); a tap selects that system's bars in Bars mode, the PDF follows. Discard draft on an OMR draft goes back to the Tracks tab. Checked on local dev with a faked job
- [x] e2e: the whole flow with the worker mocked (local only): `Frontend/e2e/omr-flow.spec.ts`, fake worker `e2e/fakeOmrWorker.ts`, api via `Backend/docker-compose.omr-e2e.yml` (run steps in `e2e/README.md`). Found and fixed: the paged merge didn't mark page seams as new pages, so linking dropped voices the previous page's last system hid (c406cc1); deleting a piece left its jobs' scans and output dirs (6bb7935)
- [x] After salvage, delete the `omr-editor` branch (2026-12-31)

**Tasks (Human):**
- [x] Set up a Google Cloud project with billing on for Cloud Run (free tier covers our volume)
- [ ] Run a real multi-page SFCC scan end to end on local dev, then on prod

### M2 Review page editor [~]

Steps 1-5 are done on the notation engine. What's left is model edge cases.
e2e: `Frontend/e2e/review-editor.spec.ts`, local only.

**Acceptance criteria:**
- [x] Renumbering keeps the first bar's number when it isn't 1 (excerpts)
- [x] Mid-piece `implicit` bars are not counted as bars
- [x] Slurs and other spanners across a deleted bar are cleaned up
- [ ] `npm run check` / `test` / `build` green

**Tasks (Claude):**
- [x] Fix the three model cases above in `musicxml/editableScore.ts`, with tests (0d48a22, e8cf35d, 8b6e33f; voltas reconnect instead of dropping; a saved draft's renumbering still shifts the OMR low-confidence jumps)

**Tasks (Human):**
- [ ] Real-browser pass correcting a real piece end to end (edit, Save draft, Approve)

### M3 Practice and Sing [~]

Step and Sing mode are live (Sing shipped in `07ff2cc`). The audio pitch
drift is resolved (the `<audio>` bridge; computers play direct). Sing-along
scoring was superseded by the sing game. Device checks live in M6.

**Acceptance criteria:**
- [ ] Sing calibrates latency per device, on the piece page as well as after a game run
- [ ] `npm run check` / `test` / `build` green

**Tasks (Claude):**
- [ ] Sing automatic latency calibration (S6): the game offers a one-tap fix after a run; the piece page has nothing yet
- [ ] Score note colouring through the engine's `setNoteColors`, if still wanted (ask first)

**Tasks (Human):**
- [ ] Sing-test a run on laptop speakers, headphones and AirPods; do verdicts feel fair, does the trail land on time
- [ ] notation-engine: adopt the step-sequence builder (`practice/stepSequence.ts`) as a public engine helper

### M4 UI cohesion [~]

Proposals 1 and 2 from `docs/UI_REVIEW.md` are done (one name per concept,
sliders icon for Practice Setup, Review & edit in that drawer).

**Acceptance criteria:**
- [ ] Shared `ui/` primitives (Segmented, IconButton, TabStrip) used where those patterns appear
- [ ] Dock and group header rebuilt on them
- [ ] `npm run check` / `test` / `build` green

**Tasks (Claude):**
- [ ] Build Segmented, IconButton and TabStrip in `ui/` and migrate call sites
- [ ] Then the dock and group header proposals from `docs/UI_REVIEW.md`

**Tasks (Human):**
- [ ] Look over the result on phone and desktop

### M5 Custom lines [ ]

A piece can carry lines beyond SATB and accompaniment: solos and small
subgroups (Ezekiel's "Altos" / "2 Tenors" lines, misnamed "Alto 2" /
"Tenor 2" by `add_ezekiel_divisi.py`; its solo isn't in the score yet).
Likely a third `PartChoice` kind in `ConfirmPartsPanel.svelte`. Design not
started.

**Acceptance criteria:**
- [ ] Design agreed: how a line is recognised (file part name, admin choice, or both), its label, mixer and score defaults, whether singers can be assigned, where it's stored
- [ ] Ezekiel's lines show under their real names

**Tasks (Human):**
- [ ] Settle the design questions above

### M6 Device checks [ ]

Human-only checks on real devices and accounts.

**Acceptance criteria:**
- [ ] Every item below checked or turned into a bug

**Tasks (Human):**
- [ ] Phone: iOS Safari tap-to-hear sounds on the first tap; full-volume chord not too loud; note-select radius (half a staff space, farther plays the chord)
- [ ] Sing Playhead default (-300 ms) on phones and Bluetooth
- [ ] Engine renderer: dark theme, touch pinch, iOS Safari, long scores like Der Abend, a divisi-section piece
- [ ] Step mode: first-tap audio on iOS Safari, own vs other parts volume, practice bar phone layout, scroll-follow on Der Abend, default part
- [ ] Mic: start the tracker from a tap, sing A4, check note and cents, stop and confirm the mic indicator goes off
- [ ] Sing on a phone and iOS Safari: echo cancellation vs quiet mics, playback after the mic prompt, own part not scored as sung
- [ ] Sing: unplug headphones mid-song on an iPhone (wired and Bluetooth), in the game and on the piece page
- [ ] Sing without headphones: does the lower silence level pick up the other parts from the speaker
- [ ] Ezekiel: pickup barlines line up in the app
- [ ] Backend piece playback as member and guest, including password-protected groups
- [ ] PDF markup: pen, stamp, eraser, undo, mode toggle, audio-source picker on a touchscreen
- [ ] Performance view on an iPad with Apple Pencil (palm, finger scroll, text tool), a Bluetooth page-turn pedal, offline set list in airplane mode
- [ ] Piece Notes (if re-enabled): director and personal notes, admin and member
- [ ] Group markup layers, admin draw target, cue points (place, tap to jump, edit, guest view)
- [ ] Guest name-match reconnect on a real phone or second browser
- [ ] Carpool board and guest posting; carpool map once a Google Maps API key is set
- [ ] Lyric generation on "The Challenge of Thor": generate, review, AI-edit spot fixes, approve

### M7 Page list and Add page [x]

Decided 2027-01-02. Admins see only the pages that are on, and add the rest
when they want them. "On" is the existing `GroupPageSettings.enabled`;
removing a page turns it off and never deletes its data. Released
2027-01-02.

**Acceptance criteria:**
- [x] Admin and member views list the same pages; no off page shows in either
- [x] "+ Add page" in the Settings tab's Pages card (moved there from the tab strip at the owner's request) offers every built-in page that is off; adding one puts it in the list, and a blank page opens
- [x] A page can be removed from Settings, and adding it back restores its content
- [x] A new group starts with Homework, Tracks, Members and About; existing groups keep what they have on
- [x] Backend pytest and frontend `check` / `test` / `build` green

**Tasks (Claude):**
- [x] Backend: seed all 8 rows, only the 4 starters enabled; demo seed keeps every page on; tests
- [x] Frontend: drop the admin bypass and "Show only active pages" (`adminPagesPref.ts`); Add page menu; Pages card with audience and Remove; en and es strings
- [x] Guest join link keeps working when Tracks is closed but another page is open

**Tasks (Human):**
- [x] Remove Teams from the groups that don't use it

### M8 God admin [x]

Decided 2027-01-02. `User.is_superadmin`, set only in the database, never
accepted or changed by any API. Accounts are handed over with a single-use
set-password link, never a temporary password. Released
2027-01-02, with the owner's account flagged on prod.

**Acceptance criteria:**
- [x] `/admin` lists every group; anyone but a superadmin gets a 404, in the page and in every route behind it
- [x] Create a group with its first admin by email, without the superadmin becoming a member
- [x] Add and remove a group's admins by email; an unknown email creates the account and returns a 7-day single-use link to copy
- [x] An email that already has an account gets no link, and its password is untouched
- [x] Delete a group after typing its name; no rows or stored files are left behind, other groups and all accounts intact
- [x] `POST /groups` is superadmin only; `/groups/new` shows everyone else a request form (group name, their name, email, optional note), no account needed, rate limited
- [x] `/admin` lists open requests with a count; approving one prefills the create-group form and ends with the set-password link, dismissing one removes it from the list
- [x] Migration checked from scratch on real Postgres

**Tasks (Claude):**
- [x] Migration and `require_superadmin` dependency
- [x] Set-password link on `PasswordResetToken` with its own expiry; the raw token is never logged
- [x] Group deletion service covering every table that points at a group (`carpool_events.group_id` has no FK on prod, see Backlog) and stored files
- [x] `group_requests` table, public request route and form
- [x] Admin routes and `/admin` page (groups, admins, requests)

**Tasks (Human):**
- [x] Confirm the owner account before the flag is set on prod
- [x] Delete a throwaway group from `/admin` on prod (done 2027-01-02, two test groups, nothing orphaned)

### M9 Page builder [x]

Decided 2027-01-02. A custom page is a title plus an ordered stack of
blocks. v1 blocks: Text, Checklist (ticks stay in the browser), Sign-up
(names visible to everyone who can see the page), Poll (totals to everyone,
names to admins). No columns, styling, nesting or raw HTML. The old
`GroupCustomPage` (B23, dropped in B31) had one fixed template per page;
this has blocks instead.

**Adding a block type must touch only its own files plus one registry line
on each side, with no migration:**
- `group_pages`: group, title, slug, position, audience, min identity.
- `page_blocks`: page, `type` (plain string, no DB enum or check), position, `config` JSON.
- `block_responses`: block, `item_id`, user, `value` JSON. Shared by every block that stores answers.
- Every item in a config has a stable id, so rewording keeps its ticks and answers.
- Backend registry, type to handler: config schema, whether it takes responses, response rules (limits, single or multiple), and what each viewer may see. Routes, permissions, ordering and deletion are generic and never branch on type.
- Frontend registry, type to label, icon, empty config, View and Editor components. The page and the Add block menu loop over it; an unknown type renders nothing instead of breaking the page.

**Acceptance criteria:**
- [x] Admin creates a blank page from Add page, then adds, edits, reorders and deletes blocks
- [x] Members and, on an open page, guests can sign up and vote; guests reuse the anonymous participant identity
- [x] Sign-up limits hold under simultaneous requests
- [x] A non-admin's response payload never contains poll voters' names
- [x] Rewording an item keeps its responses; deleting one that has responses asks first
- [x] Merging or deleting an account, season reset and group deletion all handle responses
- [x] A test registers a throwaway block type and runs it through the generic routes, proving the extension point

**Tasks (Claude):**
- [x] Tables, registry and generic routes, with Text and Checklist
- [x] Page view and editor, tab strip and Add page entry, clean URLs
- [x] Responses, with Sign-up and Poll
- [x] Guest access

## Backlog

- Page builder leftovers: reordering pages, a minimum identity control in the UI (API only today), a browser check of the demo admin preview's read-only blocks.
- Forgot-password still logs its raw reset link (needed until email sending exists).
- Home still lists homework and responsibilities from a removed page for admins (the backend always lets admins through).
- Schema drift older than M1, found by `alembic check` on a fresh Postgres (2026-12-31): `carpool_events.group_id` has no foreign key to `groups.id` in the migrations (the model declares one), and `groups.join_code` is a unique constraint plus a plain index where the model wants one unique index. Uniqueness holds either way; the missing FK allows orphan carpool events. Fix with one migration, checked from scratch
- Repeats: all modes play written order; expand repeats together (engine `measurePlayOrder` plus a play-order clock).
- Sing-along S4 pitch-line overlay: geometry in `practice/pitchLine.ts` exists, unused.
- `assignVoiceParts`: all-unnumbered or colliding voice numbers still use mean-pitch order.
- Real job queue (Celery/RQ) if OMR, responsibility reminders or the anonymous sweep need scheduling.
- Weekly note structured sections (JSONB `structured` column), only if admins ask.
- Decide diff/patch vs full re-upload semantics for a group "modification".
- Group invite flow (email invite vs join code), not designed.
- Set `AWS_*` object storage env vars on Render; re-upload the 6 lost modification-version PDFs.
- Responsibilities: recurrence, reminders, swap requests, approval signups, cross-group templates (need a job runner or design).
- Transactional email provider (Resend/Postmark) for real password resets; carpool notifications depend on it.
- Carpool match emails once a claim or rider interest exists; needs an optional email field on `CarpoolPost`, with a warning when skipped.
- Re-enable Google Sign-In: publish the consent screen (project `divisi-506916`), re-add the client ID/secret on Render.
- Decide the anonymous-participant retention window for `scripts/prune_anonymous_participants.py`.
- Track "last opened piece" server-side for a real Home "Continue practice" card.
- `/groups/new`: add description and default-sections fields to `GroupCreate`.
- Independent polyphony on one staff in player-generated MusicXML (multi-voice, not chords).
- Server-rendered stems pipeline is dormant: soundfont quality unheard, live tempo would need time-stretching.
- Always build the frontend with `PUBLIC_API_BASE_URL` set (`.env.production`), never a bare build.
- `generate-lyrics` layers onto the live version's old lyrics; regenerate from the pre-lyrics source first.
- Score import steps seen in the per-piece scripts but not extracted yet: prepend rest bars a source lacks (pickup or piano intro), copy lyrics from a prior approved version through a measure map, move a passage between two parts' staves, write the `divisi-staff-layout` miscellaneous field, an OCR lyric typo table, fetch a pinned source from object storage with its SHA check.
- Point the scripts in `Backend/local_scripts/` at `app/scoreimport/` (they still carry their own copies of onsets, syllables and chord splits).
- Score import, part linking leftovers: Audiveris drops measures from the piano part (Thor 135 of 137 bars, 113 and 117 missing) and the linker keeps it whole; condensed-staff splits copy OCR misses (The Fountain m16 to 18 TB read as single notes, so T and B double); `link_parts` trusts that part order follows the page and that the fullest system shows every voice; the Review page should show the `LinkReport`/`ClefReport` and its low-confidence systems.
- God-file cleanup: `groups/[id]/+page.svelte` tabs, `ResponsibilitiesTab`, `db/models/` split, player composables.
