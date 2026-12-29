# Divisi — Plan

Divisi is a choir-practice web app: synced audio + notation playback, PDF
markup, groups/homework/responsibilities/carpool, and guest join links.
Backend is FastAPI/Postgres (Render + Neon); frontend is SvelteKit
(Cloudflare Workers). A native iOS app existed early on and is paused/
backlogged (see `README.md`).

For the product description, see `README.md`. This file tracks current
state and what's still open; it doesn't re-derive the full build history.

**Top-line status (2026-09-14):** The backend is fully built and deployed —
everything shipped so far is on `main`, and Render auto-deploys from `main`
on every push, so the live backend matches `main`'s head. The frontend is
fully built and committed to `main` too, but frontend deploys are a
**manual** step (`npm run build && npx wrangler deploy`, see
`Frontend/README.md`) — most of the last several days' frontend work hasn't
had that manual redeploy or a real-browser/touchscreen confirmation pass
yet, which is the single biggest bucket of open work below. A separate OMR
pipeline + in-app notation editor track is parked on the `omr-editor`
branch, not on `main`.

## Shipped

- **Backend**: scaffold, auth, groups/membership, pieces/versions/
  distribution/review, annotations+sharing, guest join links + privacy
  controls, homework, group page visibility, responsibilities, account
  security (password reset, Google OAuth), piece/group PDF markup + cue
  points, progressive/anonymous-participant accounts, demo "Preview Admin",
  a Carpool tab (events, posts, seat claims, standing board, direction, map,
  guest read+write), guest About/Info access, a guest local-display-name
  edit synced server-side, and admin-triggered lyric generation from a
  piece's PDF (Groq-classified, sequentially injected as MusicXML
  `<lyric>` elements).
- **Frontend**: standalone player prototype, guest join flow, full app-shell
  UI wired to the real backend, real piece uploads, group page settings,
  Responsibilities, Weekly Notes, Spanish localization, app-wide error
  handling, bundled-piece lockdown, PDF markup (pen/stamp/eraser/undo, mode
  toggle, group layer, cue points), audio-source picker, local-profile/
  guest-reconnect flow, demo Preview Admin entry point, Carpool UI (board,
  map, claims, direction, guest posting, contact-phone/rider-interest),
  tab-strip/navigation cleanups, piece-list availability + sort,
  chord-based divisi auto-split (pitch-rank-per-onset, unison onsets on
  both desks; audio/mixer-only, does not add a staff to the score), and a
  Tracks tab "Generate lyrics from PDF" admin button.
- **Season reset + piece archive** (0d79763, 2026-12-18): admin-only piece
  archive (`pieces.archived_at`, migration `a7d3c9e5b1f2`; archived pieces
  404 for members and guests, admins keep everything) with an Archive
  action and a collapsed "Archived" section on the Tracks tab, plus a
  "Start new season" danger-zone card on the About tab
  (`POST /groups/{id}/season-reset`: typed-name confirm, one transaction,
  deletes homework, carpool, weekly notes, responsibility dates/signups,
  team signups; optionally archives every piece; keeps schedules, roles,
  teams, and the standing carpool board). Deployed 2026-12-23.
- **Set lists, performance view, drawing on the score** (2026-12-23,
  migration `b2e7d4f9a1c6`): admins keep several named, ordered set lists on
  the Tracks tab. `/perform/[id]` shows one full screen, piece to piece, on
  the PDF or the engraved score, turned by tap, swipe or foot pedal
  (`Frontend/src/lib/perform`). The markup pen now draws on the engraved
  score too: marks are anchored to a measure and staff
  (`components/score/scoreGeometry.ts`), so they follow the music when it
  reflows. Markup is saved on the device first and synced behind that; a set
  list can be saved for offline use (`src/service-worker.ts`,
  `lib/offline`). Signed-in members only, no guest route. Deployed
  2026-12-23.
- **iOS app**: paused 2026-08-27, code removed from `main` 2026-09-14 (see
  the `pre-cleanup-audit-20260914` tag to recover it). Portability
  constraint (keep pure-algorithm logic free of platform types) stands if
  it's ever resumed.

- Group nicknames and clean URLs (2026-12-18, 8009fc3 + 38982d8): admin-set
  unique nickname in the About tab; `/<nickname>`, `/<nickname>/<tab>` and
  `/<nickname>/<piece-slug>` via a `reroute` hook and `/api/clean-url`.
  Guests need the group's guest password at the clean URL (no password: "ask
  your director", join code never revealed). Piece slugs set once at
  creation, stable on rename, tab names reserved. Old `/groups`, `/join`,
  `/piece` links unchanged. Migration `b8e4d2a6c1f3`. In-app links go
  through `groupHref`/`groupTabHref`/`pieceHref`/`guestPieceHref` in
  `$lib/cleanUrls.ts` (Home, library, Tracks, Homework, review page,
  new-homework, join-link redirect for members). Guest piece links are
  clean only for a logged-out guest already on the group's clean URL
  (unlocked password group); `/join/{code}` guests keep `?code=`. Still on
  old URLs by design: the piece page's no-history back fallback (library
  for members, `/join/{code}` for `?code=` guests), admin sub-pages
  (`/groups/{id}/admin/...`), and the demo admin preview.
- Piece Notes hidden from the UI (2026-12-18, b8204c5) behind
  `PIECE_NOTES_VISIBLE` in `Frontend/src/lib/features.ts`; code kept.

## Open work

**Handoff (2026-12-29, end of session):**
- Prod frontend runs `6366b84` (deployed 2026-12-28): the Review page
  editor (steps 1 to 5), Sing mode, and everything listed in the 12-24
  handoff. Backend is `f7b222a` (no Backend change since). Sing's Playhead
  setting defaults to -300 ms, measured by ear on Mac speakers; phones and
  Bluetooth are unmeasured.
- Open, not diagnosed: playback sometimes sounds out of tune after moving
  between pages (Mac speakers, so not a Bluetooth sample-rate switch). Both
  pages destroy their player on unmount; suspect a second live player (a
  piece-to-piece client nav reusing the page) or a stale `AudioContext`.
  Count the `[divisi audio]` console lines per page visit to check.
- Open: the owner hears a wrong note in Lacrymosa's first "La" chord (bar 3),
  Listen mode too. File, parse and playback MIDI all give D minor (D3 D4 F4
  A4, piano D2 D3 F4); the piano's C#5 half a second later is in the
  arrangement. Next: tap the chord's notes one by one with tap-to-hear.
- Check on a phone: tap-to-hear on iOS Safari (first tap must sound), the
  full-volume chord (maybe too loud), and the new note-select radius (only
  within half a staff space; farther plays the chord). Sing's Playhead
  default (-300 ms) is unmeasured on phones and Bluetooth.
- Open bug, not reproduced: the owner says the performance view "won't let me
  scroll properly". Wheel scrolling worked in Chromium and WebKit, PDF and
  Score, on the local "Ensayo" set list. Ask what goes wrong (snaps back,
  jumps a page, no movement; trackpad or touch) before changing anything.
- Prod data added this session: group "TesteosChilensis" (owner admin) with the
  4 Requiem pieces copied from the Divisi Demo Choir.
- Local dev data: the owner's account with the same group, pieces and an
  "Ensayo" set list; plus test users from subagents.
- Device checks still open now that the engine is the only renderer: iOS
  Safari, long scores like Der Abend, a divisi-section piece, Sing mode on a
  phone (echo cancellation and quiet mics).

### UI cohesion [ ] (reviewed 2026-12-24)

Full review with ranked proposals, a design-system table and quick wins in
`docs/UI_REVIEW.md` (screenshots kept locally, gitignored, in
`docs/ui-review/`). Done: proposal 1 (one name per concept: Homework,
Pieces, About, Score | PDF, Mix; admin mode never renames tabs) and 2 (sliders
icon for Practice Setup, Review & edit as an admin row in that drawer, pen
z-index bug). Sing's own sliders button and drawer are gone: in Sing mode
Practice Setup has a Sing section (loop, count-in, strictness, mic test).
Next: shared `ui/` primitives (Segmented, IconButton, TabStrip) before the
dock and group header.

### Review page editor [ ] (started 2026-12-24)

The in-app score correction tools from `omr-editor`, brought onto the
existing Review & edit page (`piece/[id]/review/`) on the notation engine
instead of OSMD. Correction only; OMR (scan to score) and the old
`/piece/[id]/edit` route stay out of scope.

- [x] 1. Port the editing model: `musicxml/editableScore.ts` (MusicXML DOM
      mutated in place) and `editHistory.ts` (snapshot undo/redo), with
      tests. `exportMusicXml` fixed for Chrome, whose `XMLSerializer` keeps
      the `<?xml?>` declaration (the branch wrote it twice: unparseable).
- [x] 2. "Edit notes" mode: tap a note (engine note id ->
      `components/score/editableNoteMatch.ts`, by staff, bar, onset in the
      bar, pitch, voice), toolbar for pitch up/down (Shift: octave), note to
      rest, flat/natural/sharp, whole to 16th plus dot, undo/redo, keyboard
      shortcuts; "Save draft" writes the working draft (`saveEdits`:
      `POST .../working-draft` when on the live version, then
      `PUT /library/versions/{id}/file` as plain `.musicxml`); Approve
      publishes. Unsaved edits block Approve and warn before leaving. e2e:
      `e2e/review-editor.spec.ts` (local only).
- [x] 3. Clef and key: the toolbar's "Staff" button swaps the note tools
      for a Clef or Key tool about the selected note. Clef (Treble, Treble
      8vb, Bass, Alto) goes on that note's part + staff over a bar range
      (default: the note's bar to the bar before the next clef change), typed,
      picked on the score with the AI edit form's two-tap picker (now
      `components/score/barRange{,.svelte}.ts`, one `BarRange` each) or
      "Whole part" in one tap. Key goes in every part from the note's bar
      until the next key change. Pitches never change (`ClefSpec` gained
      `octaveChange`; `clefRunEnd`, `nextKeyChange` added). Fixed: the
      engine drew treble 8vb an octave low (it read `<pitch>` as written
      on a treble staff); since engine 47fefdc a pitch is sounding pitch
      on every clef and treble 8vb's lines are E3 to F4, so the Lacrymosa
      tenor's opening D4 sits on the fourth line.
- [x] 4. Bar tools: a Notes | Bars switch in the edit bar. In Bars mode a
      tap (on a note or not) selects its bar, a second tap or Shift+tap
      makes a range (`nextBarSelection` in `components/score/barRange.ts`,
      0-based model indices; only the label prints numbers), drawn as a
      faint accent band over every staff (`barBand` prop on
      `EngineScoreView`, built by `barBandRects` in `engineAdapter.ts`,
      scrolled into view when off screen). Toolbar: Insert before / after
      (how many, default 1, at most 32), Delete, deselect; keys Left/Right,
      Shift+Left/Right, Backspace/Delete, Esc. Same history as note edits,
      so undo, Save draft and the leave guard work unchanged. The PDF pane
      turns to the selected bar's page (note or first bar), only when that
      page differs from the last one it turned to
      (`components/score/pdfPageForBar.ts`: `<print new-page>` breaks when
      they make as many pages as the PDF, else the bar's share of the
      piece; `PdfView` gained a bindable `pageCount` and `scrollToPage`
      moves only its own scroller). Fixed in the model:
      `deleteMeasures(start, end)` (all or nothing, never empties a part;
      `deleteMeasure` delegates) carries what the removed bars set
      (divisions, key, time, clefs per staff, ...) into the next bar unless
      it opens with its own, moves page/system breaks along, and strips tie
      halves left dangling; `insertMeasures(-1, n)` moves the old first
      bar's opening `<attributes>` and `<print>` into the new first bar;
      renumbering keeps a pickup (`implicit="yes"` first bar) at 0. The edit
      bar is compacted at phone width so the switch fits on one row. e2e:
      Bars round trip and a phone check in `e2e/review-editor.spec.ts`,
      run locally (6/6 on a warm dev server; the first run after starting
      the dev server can fail a save test while Vite reloads for new deps,
      which also leaves a local draft behind).
      Open: renumbering still starts at 1 for a score whose first bar is
      not 1 (an excerpt from bar 37); mid-piece `implicit` bars count as
      bars; slurs and other spanners across a deleted bar are not cleaned
      up.
      Review findings on c671cf1 fixed (2026-12-28): a reload clears the
      bar selection (a save keeps it, clamped); the PDF's last page is only
      remembered once `PdfView.scrollToPage` really scrolled (it now returns
      that, and waits for a bindable `ready`), and is forgotten on leaving
      edit mode, Notes | Bars, a PDF (re)load and a hand scroll
      (`onManualScroll`); `dropDanglingTies` matches by staff, voice and
      pitch; the band reveal is keyed on the loaded score too (an insert or
      delete reveals against the new layout) and scrolls both axes via
      `nearestScrollable`; inserting before a pickup drops its `implicit`
      (the bars go where asked, numbering from 1); deleting the final bars
      moves the closing right barline onto the new last bar; a delete
      carries the last `<sound tempo>` into the next bar (as a direction,
      unless that bar sets its own at its start); `barBandRects` groups by
      line in one pass; `clampBarSelection` / `barSelectionFor` moved into
      `barRange.ts`, tested.
- [x] 5. Audition (2026-12-28): in Notes mode the selected note sounds when
      a tap or Left/Right selects it and when its pitch changes (up/down,
      accidental); duration, note-to-rest and undo stay silent. A tap on no
      note (only one within half a staff space of a head still selects it)
      sounds every note sounding at that moment in every part, held notes
      included: `EngineScoreView`'s new `onTimeClick` reports the written
      time under the tap (`onsetAtPoint` in `engineAdapter.ts`: the line,
      the bar under x, the latest onset at or left of it), and
      `pitchesSoundingAt` (`practice/stepSequence.ts`, which
      `otherStavesSounding` now uses) picks the pitches. Sounded with
      `MidiPlayer.previewChord`, never moving playback; silent while
      playing, in Bars mode, and while picking the clef's bars. e2e checks
      the probe's `auditions` list (headless plays nothing).

### Practice modes [ ]

Scoped 2026-11-12. Slices 2, 3, 4, 5, 7 done; engine is the only renderer (52e1326). Adds Step mode (note by note) and Pitch
mode (microphone, "wait for pitch") beside today's Listen mode, on the
notation-engine score view (vendored at `Frontend/vendor/notation-engine`
via `npm run sync:engine`; source repo `~/projects/notation-engine`).
Listen mode already drives the engine cursor from the app's own player.

**Decisions (human, 2026-11-12):**
- Step and Pitch mode walk measures in **written order**, matching Listen
  mode, whose audio does not expand repeats. Repeats across all three
  modes are a later, separate slice (see Backlog).
- ~~The engine becomes the **default renderer** before the practice modes
  ship (Slice 2); OSMD stays reachable via `?renderer=osmd`.~~ Superseded
  (human, 2026-12-24): the engine is the **only** renderer. OSMD, the
  `?renderer=` switch and `RenderSourceBadge` are removed; old
  `?renderer=` params are ignored.
- The step-sequence builder is built in **Divisi first** and moved into
  notation-engine once Step and Pitch mode have settled its shape.
- Pitch mode is one part at a time (monophonic detection, no chords).
- Wait for note is removed (human, 2026-12-24): the sing game is the piece
  page's third mode, **Sing**, in place of the score under the same header and
  dock (see Sing game below). Slice 7's `PitchSession`, `PitchModeController`,
  `PitchPracticePanel` and `PitchSettingsPopover` are gone.

**Where things live:**
- Divisi: everything in Slices 0 to 8: step sequence (for now), mode UI,
  YIN detector, mic tracker, pitch session logic, `MidiPlayer` additions.
- notation-engine: `renderer.setNoteColors` (new, per-note ink; today's
  `setStaffColors` only colours whole staves), and later the step-sequence
  builder. The YIN detector is not notation-specific and stays in Divisi.

**Acceptance criteria (whole milestone):**
- [x] Engine is the only score renderer (OSMD removed, 52e1326)
- [ ] Step mode steps a chosen part (or all parts) onset by onset on real
      pieces, with touch buttons and arrow keys, playing each step
- [x] ~~Pitch mode advances on a held, in-tune sung note and shows how far
      off the singer is~~ Dropped 2026-12-24 with Wait for note; Sing mode
      (the sing game) is the pitch practice
- [ ] `npm run check` / `test` / `build` green throughout

**Tasks (Claude):**
- [x] **Slice 0: Foundation.** Remove the `[DEBUG-a4f2]` pitch-drift probe
      from `Frontend/src/lib/audio/player.ts` (or keep it only until Slice
      1's diagnosis lands), sync the vendored engine to v0.3.0, and commit
      the engine path (`?renderer=engine`, tap-to-select, read-mode arrow
      stepping, `RenderSourceBadge`). Acceptance: check/test/build green;
      `vendor/notation-engine/VERSION` shows 0.3.0 with a clean SHA.
      After the sync, pass `header: false` to `mountScore` in
      `EngineScoreView` (no title block, like OSMD's `drawTitle: false`).
      Partly done: engine path committed on 0.1.0 (e9bb335); synced to
      0.3.0 (045ac8f) with `header: false`, Step mode skipping hidden
      notes (78778c1). The `[DEBUG-a4f2]` probe is gone from `player.ts`
      (verified by grep, 2026-12-11).
- [ ] **Slice 1: Fix the audio pitch drift.** After a while on a piece,
      playback and tapped notes go flat (C4 measured at 258 Hz vs 261.6,
      about 24 cents) and sometimes recover; a fresh tab is in tune. Ruled
      out so far: the synth's own output (in tune in a headless loop), the
      `AudioContext` clock (audio/wall ratio stays 1.000 while flat), and
      resetting the `<audio>` element's `srcObject`. Main suspect: the
      `MediaStreamAudioDestinationNode` -> `<audio>` bridge (kept for iOS
      background audio). Acceptance: diagnosis confirmed by the human's
      `__divisiAudio.direct()` test, fix in, tuner stays in tune after
      long use. Gate for Slice 2.
- [x] **Slice 2: Engine is the only renderer, OSMD removed.** Done
      52e1326. `EngineScoreView` draws every score (piece page, review
      page, perform view, `AdaptiveScoreView` sections); deleted
      `ScoreView.svelte`, `score/osmd.ts`, `osmdNotePitch`,
      `scoreTreatments`, `scoreRenderer.ts`, `RenderSourceBadge` and the
      `opensheetmusicdisplay` dependency. Step and Pitch mode now show on
      the plain piece page. `e2e/step-mode.spec.ts` checks an old
      `?renderer=osmd` link still opens the engine view. Decided by the
      human before the renderer checks below, which still stand.
- [x] **Slice 3: Step sequence (pure).** Done 5a21a86 (`src/lib/practice/stepSequence.ts`). From the engine `Score`, a part
      filter (staves) and written order: the list of steps, each with its
      onset (whole notes), note ids and MIDI pitches. Rests skipped by
      default, a chord is one step, a tie continuation is not a new step,
      grace notes skipped. In `engineAdapter.ts` (or a sibling module).
      Acceptance: unit tests through `importMusicXml` on real fixtures.
- [x] **Slice 4: Mode switch + Step mode.** Listen / Step / Pitch switch
      on the piece page. Step mode: a practice cursor (highlight via
      `renderer.setPlaybackCursor` + `redrawMeasure`, follow-scroll via
      `view.scrollToNote`), touch-sized previous / replay / next buttons,
      arrow keys on desktop (in Step mode they move the practice cursor,
      not the Listen-mode selection), a part picker, and an "also play
      the other parts" toggle (others quieter). Needs a `MidiPlayer`
      addition that sounds several notes at once at per-note volumes.
      Acceptance: component/unit tests for the stepping state, plus a
      Playwright pass stepping a real piece.
      Done 102e4fd (`stepSession.ts`, `e2e/step-mode.spec.ts`, run with
      `--no-deps`). Scoped out: declared divisi layouts
      (`AdaptiveScoreView`, needs a cross-section staff mapping). A step
      now sounds for its written length (longest note of a chord, at the
      current tempo, clamped to 0.15 to 4 s): cfd28d5.
- [x] **Slice 5: Pitch detector (pure).** YIN or similar over a
      `Float32Array` and sample rate, returning frequency + confidence.
      Acceptance: unit tests on synthetic signals (sines across the vocal
      range, vibrato, noise/silence rejected, octave-error cases).
- [x] **Slice 6: Mic tracker.** `getUserMedia` only after a user gesture,
      per-frame detection, reports nearest note and cents off, full
      cleanup on stop (tracks stopped, nodes disconnected). Needs HTTPS
      (localhost is fine). Acceptance: unit tests with a fake stream/frame
      source; manual mic check.
      Done ab97759 (`micTracker.ts`, injectable getUserMedia, AudioContext
      and frame clock). Manual mic check is a human task below.
- [x] **Slice 7: Pitch session logic (pure).** State machine: the target
      is the current step of the chosen part; holding within a tolerance
      for a hold time advances; rests auto-advance; settings for tolerance
      (default ±30 cents), hold time (default 400 ms) and "any octave".
      Acceptance: unit tests on synthetic frame sequences (hold, wobble
      out and back, wrong octave with and without "any octave", rests).
- [x] **Slice 8: Pitch mode UI.** Removed 2026-12-24 (Wait for note dropped,
      Sing mode replaces it); kept below as history. Mic permission flow (prompt, denied,
      unavailable), tuner-style cents needle, settings, matched note turns
      green. Until `setNoteColors` lands in the engine, mark the current
      note with the selection colour instead. Matching the last step goes
      straight to `finished` with no one-frame `matched` state, so the UI
      turns that last note green from `finished`. Acceptance: Playwright
      pass with a fake mic stream; human sing-test below.
      Done (UI, unwired): `practice/pitchMode.ts` (`PitchModeController`:
      prompt / requesting / listening / denied / unavailable over an
      injected `PitchTracker`, `micErrorKind`, `needlePosition`,
      `matchedStepIndex`, unit-tested), `PitchPracticePanel.svelte`
      (needle with in-tune band and hold bar, green "in tune" flash held
      600 ms after a one-frame match, green finish, settings: tolerance 30
      cents, hold 400 ms, any octave), piece page Pitch button, part
      picker, tap-to-jump, current step in the selection colour.
      Tracker wired (92ef17a): `practice/pitchTracker.ts` adapts `MicTracker`
      (NotAllowedError to denied, NotFoundError or no mediaDevices to
      unavailable, unit-tested), so the Pitch button is live.
      Tap to hear (a2d2e95): tapping a note in Pitch mode jumps and plays
      that step's target (chosen part only), plus a "Hear note" panel
      button; mic frames are ignored for the tone plus 250 ms
      (`suppressFor`, `REFERENCE_TAIL_MS`) and the hold restarts after.
      Left: (1) the Playwright fake-mic pass; (2) score note colouring via
      the engine's `setNoteColors`; (3) human sing-test.

**Tasks (Human):**
- [ ] Slice 1: when the tuner reads flat, run `__divisiAudio.direct()` in
      the dev-server tab and tap C4 again (back to 261 = the bridge).
- [ ] Renderer checks on the piece page, now that the engine is the only
      renderer: dark theme, touch pinch, iOS Safari, long scores like
      der_abend, the review page's measure picker.
- [x] notation-engine: add `renderer.setNoteColors` (per-note ink), then
      `npm run sync:engine` in Divisi. Already in the vendored 0.3.0
      (`render/renderer.d.ts`); found 2026-12-18. Divisi doesn't call it yet.
- [ ] notation-engine, after Slice 8: adopt the step-sequence builder as a
      public engine helper.
- [ ] Step mode device check on the piece page: iOS Safari audio on
      first tap, own-vs-other-parts volume, phone layout of the practice
      bar, scroll-follow on Der Abend, default part pick.
- [ ] Slice 6 manual mic check: on localhost, start a `MicTracker` from a
      tap, sing or play A4 and confirm the note and cents, then stop and
      confirm the browser's mic indicator goes off.
- [ ] Sing-test Step and Sing mode on a laptop, a phone, and iOS Safari.

### Sing game [ ] (built 2026-12-23)

**Status (2026-12-24):** on `main` (through 4c6200e), not yet deployed. Then
moved into the piece page as Sing mode (below). Next: push (no backend change,
no migration), `npm run build && npx wrangler deploy`, then the human
sing-tests under **Left** below. Unchecked: whether echo cancellation turns
quiet phone mics down too far for the lower silence level.

**Sing mode (human, 2026-12-24):** the game is the piece page's Pitch mode,
named **Sing** in the dock (Listen / Step / Sing), and Wait for note is gone.
Picking it lays `SingGame` (`embedded`) over the score and dock, which stay
mounted underneath so leaving is instant; the page's header stays. The game
follows the drawer voice (`partId`, no part menu of its own), the page's tempo
(`tempo`) and the page's mixer (no My part / Other parts sliders of its own;
own part audible, echo-cancelling mic), and opens at the bar practice was on.
Its own strip shows only the message and the counts; its settings (loop,
count-in, strictness, mic test) are a Sing section of the page's Practice
Setup (`SingSettings`, handed up as `settingsPanel`), and trail timing is
hidden behind `SING_TIMING_VISIBLE`. The page's mode switch sits in its bottom
bar (`dock`). Leaving goes back to the score at the bar where singing stopped.
`/piece/[id]/sing` is now only a redirect to `/piece/[id]?mode=sing` (a join
`code` is kept; the old `part` and `at` are not), and `?mode=sing` opens the
piece in Sing mode.

Pitch practice as a game; until 2026-12-24 on its own page, `/piece/[id]/sing`
(microphone button in the piece page's top bar, and Sing along in Pitch mode,
which opened it on the part and bar practised there). The singer's line is one endless staff
sliding under a fixed playhead, with a pill behind each note, the sung pitch
as a glowing trail over the notes, points, streaks, stars and a best score.
It follows the app theme, and its bars, Practice Setup drawer and controls
mirror the piece page's; part and tempo start from what that page last used.
A practice loop repeats chosen bars, and the bars missed most are suggested
on pause and in the results.

- `components/SingGame.svelte`: the game. Takes a parsed piece and a player.
- `practice/game/`: `timeLane.ts` (re-spaces the engine's one-system layout so
  x follows time and the scroll is steady), `pitchTrail.ts` (sung pitch to
  staff position in the key), `stage.ts` (canvases), `gameScore.ts`,
  `practiceLoop.ts`, `countIn.ts`, `heldMic.ts`, `gamePart.ts`, `timing.ts`
  (measures from the singing how late the trail lies). Tests alongside.
- The mic: automatic gain is off, so phones are quiet. `MicTracker` uses a
  lower silence level and a looser YIN threshold (`VOICE_YIN`), cuts rumble
  under 75 Hz, and resumes a suspended context (iOS). The game says so when no
  voice, or no sound at all, comes in, and Practice Setup has a mic test.
- Scoring is still `SingAlongController` + `NoteScorer`; ties now count at
  their full length here (`buildStepSequence`'s `joinTies`).
- Own part audible, as decided for Sing along on 2026-12-18: "My part" starts
  at the same level as the other parts (it can still be turned down), and the
  mic asks for echo cancellation (`createSingAlongTracker`). On the piece page
  it follows the drawer voice; only the standalone test page keeps a part
  menu.
- Covers S4 (trail) and S5 (summary, drilling misses) below. `practice/pitchLine.ts`
  is not used by it.
- `standalone/`: the same game as a self-contained page, for phone tests.

- Minimized or locked, the music, the run and a loop go on (`frameClock.ts`
  stands in for animation frames); notes the slowed timers miss are skipped,
  not marked wrong. Play and pause are on the lock screen.
- Headphones unplugged: everything pauses. `MidiPlayer` does it for every page,
  through `audio/routeWatch.ts`. A web page gets no direct signal on iOS, so
  several are watched; without microphone permission only the `<audio>`
  element's own pause and a fall in output latency (Bluetooth) are left. The
  test page's Practice Setup has an audio log of what the phone reports.
- Vibrato is judged by its centre (`NoteScorer`'s `vibratoMs`, on in the game
  only). Tried with synthetic voices on all four parts: a good amateur scores
  93-100% on Normal, wide vibrato 83-95% (55-60% before), a semitone off 0%.

**Left:**
- [ ] Human: sing-test on a phone and on iOS Safari; does the trail land on
      time (Settings, Trail timing)?
- [ ] Human: unplug headphones mid-song on an iPhone (wired and Bluetooth), in
      the game and on the piece page.
- [ ] Human: without headphones, does the lower silence level pick up the
      other parts from the speaker?
- [ ] Automatic calibration (S6): the game offers a one-tap fix after a run;
      the piece page has nothing yet.

### Sing-along scoring [ ] (designed 2026-12-18; S1-S3 done)

Superseded on 2026-12-23 by the sing game above, which keeps S1 and S2's
controller. The piece page's run UI, S3's score colours and
`e2e/sing-along.spec.ts` are gone.

Pitch mode becomes "sing along at tempo and get scored": playback runs, the
mic listens the whole time, and each of the singer's notes turns green,
amber or red on the score once it has passed, with the sung pitch drawn as
a line over the staff. Builds on the Practice modes milestone above (mic
tracker, YIN, step sequence, engine score view).

**Decisions (human, 2026-12-18):**
- Sing-along is the main Pitch mode. Today's wait-for-the-note mode stays,
  as "Practice missed notes": it walks only the notes that were red (and
  amber?) in the last run. Dropped (human, 2026-12-24): Wait for note is
  removed, so is this drill; the sing game's practice loop on the most
  missed bars covers it.
- Each missed note is drilled with context: play a one or two measure
  lead-in before it, then stop on the missed note and wait for the singer
  to sing it in tune (today's wait-for-pitch, with Hear note available).

**Defaults chosen (change if wrong):**
- Three colours: green (in tune for most of the note), amber (close, e.g.
  within 50 cents, or in tune for only part of it), red (off or silent).
  Tolerance reuses Pitch mode's setting (default 30 cents).
- ~~The singer's own part is muted during a scored run~~ Changed
  2026-12-18 on user feedback ("I should be able to hear it playing"): a run
  plays the drawer's normal mix, own part included; headphones recommended.
- End-of-run summary ("34 / 41 notes"), tap a red note to jump there.

**Feasibility notes:**
- Note colouring: `renderer.setNoteColors` already exists in the vendored
  engine.
- Pitch line: no engine change needed. `LaidOutScore` gives each note's
  head `bounds`, `staffSpacePx` and system positions. x interpolates by
  time between the part's neighbouring note heads; y is the current
  target's head offset by cents off (semitones x 7/12 x half a staff
  space), so no clef or key logic, and line breaks follow real systems.
  Drawn on a canvas overlay above the score.

**Risks / edge cases to design for:**
- Latency (output + mic, 200 ms+ on Bluetooth): a forgiving attack window
  at each note start, plus a one-time per-device calibration ("sing or tap
  along to clicks"), stored locally.
- Mic hearing the playback: own part muted; test `echoCancellation` on vs
  off for pitch accuracy; warn when no headphones.
- Very short or fast notes: too few frames to judge, so lenient rule (no
  verdict below N frames, or median-based).
- Rests and breaths: silence in a rest is correct; silence inside a note is
  a miss.
- Tempo changes mid-run, pausing, seeking: scoring follows the playback
  clock; a seek or pause ends or splits the run.
- Repeats: written order, like the other modes.
- Score not visible (scrolled away, phone rotated): scoring keeps going.

**Slices (Claude), each check/test/build green:**
- [x] **S1: Note scorer (pure).** Done ca0b0e1 (`practice/noteScorer.ts`:
      `NoteScorer` incremental + `scoreNotes` batch; 'unscored' for notes too
      short to judge; keep pushing null frames in silence or notes read
      'unscored' instead of red). Frames (time, Hz, confidence) + the
      part's notes (onset/length in ms) + latency offset + tolerance ->
      verdict per note (green/amber/red, median cents, coverage). Unit
      tests on synthetic frame streams: in tune, flat, late start, silent,
      vibrato, very short notes, rests.
- [x] **S2: Live run.** Done f270072 + cf46231 (`practice/singAlong.ts`,
      `SingAlongController`; `MicListener` in `pitchMode.ts` shared with Wait
      for note). Pitch mode has Sing along (default) / Wait for note. Start
      mutes the chosen staves (`ConvertResult.staffMixParts`), unlocks audio
      in the tap, gets the mic, then plays. Frames are stamped with the
      player's audio-clock position (one run timeline, real ms at the run's
      tempo); latency is `estimateLatencyMs` (context base + output latency,
      plus mic track latency and half the YIN window, else 60 + 40 ms),
      applied only in the scorer. Ends on Stop, pause, seek (position vs
      frame time drift > 250 ms, plus the page's own `seek`), tempo change,
      part change, leaving the mode, or all notes judged / piece end;
      verdicts kept, mic released each run. Playwright `e2e/sing-along.spec.ts`
      (fake mic, `--no-deps`). Left: tied notes are judged on the struck
      head's own length only; `echoCancellation` stays off (MicTracker).
- [x] **UI rework from user feedback (2026-12-18).** Done 2bef0b3.
      - Own part audible: Sing along no longer mutes it (mute hook removed
        from `SingAlongController`). Because the mic now hears the guide
        part on a speaker, Sing along's tracker asks for `echoCancellation:
        true` (`createSingAlongTracker`, a `MicTrackerOptions` flag);
        noiseSuppression / autoGainControl stay off (they wreck pitch) and
        Wait for note keeps the raw mic. The headphones hint says why.
      - Part picker removed: Step and Pitch follow the drawer's voice
        (`voicePart`, narrowed to the `subPart` desk). A voice with no
        staff falls back to the first part with a one-line notice that
        opens Practice Setup.
      - One slim bottom dock for mode switch + transport (one row on iPad,
        two short rows on phone portrait); Pitch settings and the Sing
        along / Wait for note choice sit behind a popover. Score area share
        in Sing along went from 65/46/79/70% to 80/77/90/85% (phone
        portrait / phone landscape / iPad portrait / iPad landscape).
- [x] **S3: Colour the score.** Done cf46231. `EngineScoreView` `noteColors`
      prop -> `renderer.setNoteColors`, redrawing only changed measures;
      `VERDICT_INKS` per theme in `theme.ts`; unscored keeps default ink;
      cursor/selection win over verdict ink. Cleared on a new run, a new
      score, Wait for note, leaving Pitch mode; kept after a run.
- [ ] **S4: Pitch line overlay.** Geometry done 9e7d627 (`practice/pitchLine.ts`,
      clamp band 3 staff spaces so an octave error clamps; points in layout
      space, map with `layoutToContainer`). Left: the canvas overlay and wiring. Canvas overlay following the rule above;
      trims to the current system; hides on silence/low confidence. Pure
      geometry function unit-tested; visual check by human.
- [x] **S5: Summary + Practice missed notes.** Dropped 2026-12-24 with Wait
      for note (the sing game has the summary and a loop over missed bars).
      Kept as written: End-of-run score, tap to jump,
      then a drill over last run's misses, in order. Per miss: seek to one
      or two measures before it (setting, default 1), play the lead-in with
      the singer's own part audible, stop at the missed note, then wait for
      pitch exactly like today's mode. On a match, go to the next miss
      (option: keep singing from here, scored). Edge cases:
      - Miss in the first measure or after a pickup: lead-in starts at the
        piece's start; if there is nothing before it, a one-measure
        count-in click instead.
      - Misses close together (within the lead-in of the next one): merge
        into one drill segment that waits at each missed note in turn,
        instead of replaying the same bars repeatedly.
      - Missed note is tied or very long: wait only for the struck head.
      - Missed note is a chord tone (divisi): the singer's chosen desk.
      - The mic must not score or match the lead-in playback: suppress for
        the lead-in plus the existing `REFERENCE_TAIL_MS`, like Hear note.
      - Lead-in tempo: the current tempo slider; offer "slower lead-in".
      - Lead-in crosses a repeat: written order, like everything else.
      - The singer taps elsewhere mid-drill: leaves the drill at that spot.
      Pure "drill plan" function (misses + measure starts -> segments with
      lead-in start and wait points), unit-tested.
- [ ] **S6: Latency calibration.** Click-track calibration flow, stored per
      device, applied in S1/S2.

**Tasks (Human):**
- [ ] Sing-test a scored run on laptop speakers, headphones, phone speaker
      and AirPods; judge whether verdicts feel fair.
- [ ] iOS Safari device check of Sing along: playback starts after the mic
      prompt (via `MidiPlayer.unlock`), playback volume/route while the mic
      is open, own part audible and not scored as sung with echo
      cancellation on (speaker vs headphones), verdict colours readable in
      all three themes.
- [x] ~~Decide whether amber notes also go into "Practice missed notes".~~
      Dropped with the drill, 2026-12-24.

### Custom lines [ ] (design not started)

Decided (human, 2026-11-14): a piece can carry **custom lines** beyond the
SATB desks and accompaniment, e.g. solos and small subgroups (Ezekiel's
"Altos" / "2 Tenors" doom-a-loom-a lines, today misnamed "Alto 2" /
"Tenor 2" by `add_ezekiel_divisi.py`; Ezekiel's solo is not in the score
at all yet). Likely a third `PartChoice` kind next to `voice` and
`accompaniment` (`ConfirmPartsPanel.svelte`). Open design: how a line is
recognised (file part name, admin choice, or both), its label, mixer and
score defaults, whether singers can be assigned to it, and where the
choice is stored.

### Other open work

- [x] Piece-view converter ignores pickup measures: its fixed grid starts
      full measures at time 0, so every barline of a piece with a pickup
      (Ezekiel: eighth-note pickup) lands late by the pickup's length.
      Found while fixing two-voice staves (75b92ad). Fixed in `c56f156`
      (MusicXML only; MIDI carries no pickup). Not yet eyeballed in the
      app on Ezekiel.
- [x] `assignVoiceParts` numbering: "Tenor" + "Tenor 2" falls back to
      mean-pitch order and can swap desks (Ezekiel tenors). Unnumbered
      parts should take the lowest free number in file order when the
      explicit numbers don't collide. May be moot for Ezekiel once custom
      lines land, still wrong in general. Fixed in `ede0272`; all-unnumbered
      or colliding numbers still use mean-pitch order.

Both halves of the ambiguous voice-part gate (Part A: `/review`
confirmation, `cf362db`; Part B: Tracks-tab direct-upload gate, `4bb9fbc`)
and the player "greying out" fix (`ace3802`) are done.

## Awaiting human verification

Frontend code for all of these is built, committed to `main`, and
`check`/`build`-clean. What's missing is a manual frontend redeploy and/or a
real browser/touchscreen/device pass — not further Claude-side building.

- [x] **Frontend redeploy.** Shipped 2026-09-15. Still needs a live-site confirm pass.
- [x] **Frontend redeploy, round 2.** Shipped 2026-09-23 —
  everything from that session's work is live on `divisi.maripi.net`.
  Still needs a live-site confirm pass.
- [ ] **Real backend-hosted piece playback**: member and guest, including password-protected groups — sounds/looks right end to end.
- [ ] **PDF markup**: pen/stamp/eraser/undo, the annotation-mode on/off toggle, and the "My mix" vs. reference-recording audio-source picker — real touchscreen/browser confirm.
- [ ] **Performance view + drawing on the score** (needs a deploy first): on a real iPad with an Apple Pencil (palm resting, finger scrolling, typing with the text tool), a Bluetooth page-turn pedal, and a set list saved for offline then opened in airplane mode. So far only checked in emulated Chromium.
- [ ] **Piece Notes panel**: director + personal notes on both the player and the Rehearsal Tracks card, as admin and as plain member.
- [ ] **Group markup + cue points**: group markup layer toggles + admin draw-target switch, and PDF cue points (place/tap-to-jump/edit, visible to guests) — real touchscreen pass.
- [ ] **Local profile / guest reconnect**: guest name-match reconnect — a real phone / second physical browser pass (already Playwright-verified functionally).
- [ ] **Carpool board UI + guest posting**: manual browser pass once deployed.
- [ ] **Carpool Map**: needs a real Google Maps API key configured (human/account step) plus a real-browser pass; currently no-ops safely to the list-only board with no key set.
- [ ] **Rendering-pipeline audio quality**: human hasn't listened to a rendered stem set to confirm the GM soundfont's quality. Low priority — the current player synthesizes client-side and never wires up the server-rendered stems at all; that pipeline is dormant, not on any critical path.
- [ ] **Lyric generation on "The Challenge of Thor"**: reverted back to its original, no-lyrics version after the 2026-09-16 NVIDIA debugging session's partial results weren't good enough to keep live. Now that generate-lyrics lands an unpublished, reviewable draft instead of auto-publishing, and "AI edit" exists to fix specific wrong measures without starting over, worth a fresh attempt: generate, review side by side at `piece/[id]/review`, spot-fix anything wrong with a targeted AI edit, then approve — real end-to-end use of the review flow, not just a synthetic smoke test.

## OMR pipeline + in-app notation editor (parked)

Built out on the `omr-editor` branch (OMR transcription, paged multi-page
handling, a working-draft slot, a full in-app MusicXML correction editor
with playback/undo/measures-mode/page-by-page review) but **not merged to
`main`**. The frontend editor surface (`/piece/[id]/edit` and everything
under it) was deleted from `main` as unverified WIP on 2026-09-01; the
backend OMR code (`Backend/app/omr/`: `audiveris.py`, `oemer.py`,
`paged.py`, `pipeline.py`) still sits on `main`, dormant and
UI-unreachable — no route on `main` ever calls it end to end.

All of that branch's own implementation work is done; what's pending there
is exclusively human real-browser passes (run a real multi-page scan
through paged OMR, step through the editor's playback/undo/measures modes,
publish a corrected draft) and two migrations that only reach production by
merging that branch (or cherry-picking) to `main` — never by a local
`alembic upgrade` against the prod `.env` (this broke production once
already, 2026-08-31).

Revisit by merging (or restarting UI work from) `omr-editor`, not by
redesigning from scratch — the design (correction-only editor on an OSMD
render, MusicXML-DOM as the editable model) was already spiked and proven.
Note (2026-12-24): `main` no longer ships OSMD at all (52e1326). The
editor's model (`editableScore.ts`, `editHistory.ts`) now lives on `main`
and drives the note tools on the Review & edit page on notation-engine (see
"Review page editor" under Open work); `EditorScoreView`, the OMR job
stores/routes and the `/piece/[id]/edit` route stay on the branch.

## Backlog

- Repeats: Listen mode's audio plays measures in written order (no repeat
  or ending expansion), so Step and Pitch mode do too. A later slice should
  expand repeats for all three together (engine `measurePlayOrder`, plus a
  whole-note clock that maps to play order).
- Real job queue (Celery/RQ) if background-task OMR processing, or
  Responsibilities recurrence/reminders, or the anonymous-participant
  sweep, ever need real scheduling instead of a manual command.
- Mid-piece tempo changes drift the OMR editor's playhead (piecewise
  ms→onset map, or a walkable tempo-map, needed).
- Weekly note structured sections/items (deferred pending evidence admins
  want structure over prose; a JSONB `structured` column is the cheap
  first step if so).
- Decide diff/patch vs. full-reupload semantics for a group "modification."
- Group invite flow (email invite vs. join code) — not designed yet.
- Set `AWS_*` Object Storage env vars on Render (`save_file` already
  supports it) and re-upload the 6 modification-version PDFs lost to old
  disk wipes before that swap landed.
- Responsibilities: recurrence rules + lazy date generation; notifications/
  reminders; swap requests + admin-approval-required signups; whether
  roles/schedules should be reusable templates across groups — all
  explicitly deferred, all need a real job runner or a design pass first.
- Pick a transactional email provider (Resend/Postmark) so password-reset
  links work for real, in place of the current server-log-only send. Now a
  shared dependency for a second thing (see next item), which raises its
  priority.
- Carpool match notifications: email each side once a match exists
  (`CarpoolSeatClaim`/`CarpoolRiderInterest` created), pointing them at
  each other's contact info to coordinate off-app. Chosen 2026-09-14 over
  SMS (no Twilio-style provider today, and "Google phone" isn't a real
  automatable-SMS option) and over in-app-only (not proactive enough).
  Depends on the transactional-email item above; also needs an email
  field on `CarpoolPost` (today it only collects an opt-in
  `contact_phone` — no email is collected for carpool at all yet).
  Decided 2026-09-14: optional, same as `contact_phone` — but the
  post/claim form warns that skipping it means no match notification
  (in-app reveal is the only fallback then).
- Re-enable Google Sign-In: publish the OAuth consent screen out of
  Testing in Cloud Console (project `divisi-506916`), re-add
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` on Render, restart the service.
- Decide the anonymous-participant retention window (N days) for
  `scripts/prune_anonymous_participants.py`.
- Track "last opened piece" server-side for a real Home "Continue
  practice" card (currently fixture/bundled-demo-only).
- `/groups/new`'s form only asks for a name — no description or
  default-sections checklist field exists yet on `GroupCreate`.
- Preserve fully independent polyphonic notation in player-generated
  MusicXML (same-onset notes render as chords; true overlapping
  independent rhythms on one staff need a multi-voice representation).
- ~~Shared OSMD-view code between `ScoreView` and `EditorScoreView`~~
  Moot on `main`: `ScoreView` (OSMD) was removed 2026-12-24, so only the
  `omr-editor` branch still has an OSMD view (see the parked section).
- Live tempo control for a hypothetical stems-backed player path — a real
  time-stretching problem, not a rate multiplier, and moot unless the
  server-rendered stems pipeline ever actually gets wired up.
- Always deploy the frontend with `PUBLIC_API_BASE_URL` explicitly set to
  the real backend URL, never a bare `npm run build` (has caused a live
  outage before by baking in a local `.env`'s `localhost` value).
- `POST /library/pieces/{id}/generate-lyrics` regenerates from the current
  live version, not the pre-lyrics source, so a second run layers onto an
  earlier partial one: notes the new run doesn't reach keep the old run's
  lyrics. Regenerate from the pre-lyrics source (or clear all lyrics first)
  before this button gets routine use.
- `groups/[id]/+page.svelte`'s per-tab split and further god-file cleanup
  (`ResponsibilitiesTab` breakup, a `db/models/` split, player
  transport/mix composables) — partially done across two cleanup passes,
  more candidates flagged but not required.

