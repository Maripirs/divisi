# End-to-end tests (Playwright)

These cover behaviour the unit suite (vitest, `src/**/*.test.ts`) can't: a
real browser, real audio (FluidSynth in an AudioWorklet), real
notation-engine engraving, and a real Backend round-trip.

## What's here

- `editor-playhead.spec.ts` — the editor score view's playhead cursor stays
  coordinated with the audio transport. This is the regression net for the
  `EditorScoreView.svelte` fixes on `feat/generate-track-from-pdf`:
  - **note-level granularity** (`SkipInvisibleNotes = false`): during
    playback the playhead visits many distinct note onsets, not a handful of
    measure starts.
  - **repeat-barline linearity** (`CursorIgnoreRepetitions = true`): the
    playhead's musical position never jumps backward while the audio plays
    straight through a repeat.
  - **main-thread responsiveness during playback**
    (`assertResponsiveDuringPlayback`): the in-page sampling interval keeps
    firing on cadence. This caught a real bug the position-only checks
    missed — the zoom/theme and seam `$effect`s call `placeCursor()`, which
    transitively reads `playheadWholeNotes`, so `$effect`'s transitive
    dependency tracking re-subscribed them to the transport position and
    ran a full `osmd.render()` on *every animation frame* during playback
    (~1.7s main-thread stalls on a 4-minute score). Fixed by wrapping those
    calls in `untrack()`.
  - **position sync**: the rendered playhead stays at or just behind
    `positionMs / msPerWholeNote`, never ahead.
  - plus the drag-to-seek gesture on the playhead bar.

- `perform.spec.ts` — the performance view: turning pages by tap and pedal,
  running on into the next piece, drawing on the engraved score. Its set list
  and markup are answered by the test and its files are the bundled demo, so
  it needs no Backend. Offline use is not covered: the service worker needs a
  production build.
- `pdf-view.spec.ts` — the piece page's PDF pane draws at the screen's own
  resolution, and only the pages near the screen. No Backend needed either:

  ```sh
  npx playwright test perform pdf-view step-mode --no-deps
  ```

- `review-editor.spec.ts`: the review page's "Edit notes" mode: taps land
  on the tapped note, transpose, undo/redo, save to the working draft,
  reload, Discard; the same round trip for the clef tool (a bar range
  picked on the score, then the whole part) and the key tool. Needs the local Backend and a piece the test user
  administers with music + PDF and no pending draft (`E2E_REVIEW_PIECE_ID`
  to pick one); it writes a draft and discards it, so local only.
  `E2E_SHOTS_DIR` saves desktop and phone screenshots.

- `omr-flow.spec.ts`: M1 "PDF to score" with the OMR worker faked, so the
  real Backend job runs (paged run, part linking and clef snap, draft
  import). "New piece from PDF", "Reading page N of M" on the card, the
  header alert, Review & edit on the draft (PDF beside it, the
  low-confidence systems, a tap selects that system's bars and turns the
  PDF to its page, also after a bar insert, undo and delete), Discard back
  to the Tracks tab, "Generate score from PDF" from the edit panel; then a
  failed job's error, alert and Try again. `fakeOmrWorker.ts` is the fake:
  the spec starts it on `E2E_OMR_WORKER_PORT` and answers each page with a
  canned Audiveris-shaped page after 4 s (`mode = 'fail'` answers 422).
  The spec makes its own pieces in the test user's first admin group
  (`E2E_OMR_GROUP_ID` to pick one) and deletes them. Local only, and it
  skips unless `E2E_OMR_WORKER_PORT` is set:

  ```sh
  # from Backend/: the api container, pointed at the fake worker on :8790
  docker compose -f docker-compose.yml -f docker-compose.omr-e2e.yml up -d --no-deps api
  # from Frontend/
  E2E_OMR_WORKER_PORT=8790 npx playwright test omr-flow
  # afterwards, back on the local Audiveris path
  (cd ../Backend && docker compose up -d --no-deps api)
  ```

## Running

```sh
# from Frontend/
E2E_PIECE_ID=<a piece id owned by the test user> npm run test:e2e
npm run test:e2e:ui        # interactive
```

The suite **skips** the editor specs unless `E2E_PIECE_ID` is set. For the
repeat-barline assertion to be meaningful the piece must actually contain
repeat barlines — ideally one generated from a PDF, where the desync was
originally found.

### Config / environment

- **Dev server**: `playwright.config.ts` starts `npm run dev` on
  `https://localhost:5173` (self-signed; `ignoreHTTPSErrors`) and reuses an
  already-running one. AudioWorklet needs a secure context — `localhost`
  qualifies, so FluidSynth loads under headless Chromium.
- **Backend**: whatever `PUBLIC_API_BASE_URL` resolves to for the app
  (`.env.local` currently points at the local docker Backend on `:8000`;
  `.env` is the deployed one). `auth.setup.ts` logs in against that same
  Backend.
- **Credentials**: `TEST_USER_EMAIL` / `TEST_USER_PASSWORD` (already in
  `Frontend/.env.local`), or `E2E_USER_EMAIL` / `E2E_USER_PASSWORD`.
  `playwright.config.ts` loads `.env` then `.env.local` itself since the
  Playwright runner doesn't.
- **Session**: `auth.setup.ts` writes `e2e/.auth/state.json` (gitignored);
  the `chromium` project loads it as `storageState`, so specs start logged
  in.

## Known limits

- No assertion on the *actual synthesized sound* — Playwright can't capture
  audio output. The tests treat `positionMs` as the audio source of truth
  and check the visual against it. (FluidSynth's AudioWorklet does run under
  headless Chromium here, so playback genuinely advances.)
- Click-to-seek on empty staff space isn't covered here — which pixels count
  as "empty" depends on the engraving. Drag-to-seek (a stable target) is.
- The mid-piece tempo-change drift the handoff flagged (`parseMusicXmlFile`
  bakes `<sound tempo>` into note `startMs` but reports a single `tempoBPM`)
  is *not* something these tests catch — `assertPlayheadTracksTransport`'s
  tolerance is one whole note. Tightening it on a tempo-change piece would
  be the way to pin that down.
