# UI cohesion review (2026-12-24)

The owner's brief: the whole UI feels "a little cluttered/clunky"; find ways to
make it more cohesive and intuitive. This review was done against `main` at
`d1123a5` on a local stack, from 69 screenshots of every main screen at phone
(390x844) and desktop (1440x900), light and dark.

Screenshots and the Playwright capture scripts are kept locally (gitignored) in
`docs/ui-review/`. Shot names end in PL (phone light), PD (phone dark), DL
(desktop light) or DD (desktop dark). Not captured: the settings drawer from
the piece page (no such entry point), and a real member account (the "member"
shots are an admin in member mode).

**Overall:** nothing is broken on any one screen. The clunkiness is many small
inconsistencies stacking up: the same thing has two or three names, the same
control is drawn three ways, and the same icon means different things on
different screens. Dark mode is in good shape. Most fixes are small or medium.

## Product decisions to respect

- Practice modes follow the drawer voice; no duplicate voice picker on the
  piece page. Slim practice UI; the score gets the screen.
- `AppHeader`'s width never depends on which in-page tab is active.
- Guest UX matches member UX as closely as possible.
- Piece Notes and score annotations are hidden on purpose (the markup pen
  replaces them; flags in `Frontend/src/lib/features.ts`).

## Proposals, ranked by impact vs effort

Status: 1 and 2 done (2026-12-24). Names: Homework, Pieces, About, Score |
PDF, Mix in every mode. Piece page: sliders icon for Practice Setup, Review &
edit moved to an admin row at the bottom of Practice Setup, pen z-index fixed.
Sing's own sliders button and Sing settings drawer are merged into Practice
Setup: in Sing mode it has a Sing section (loop, count-in, strictness, mic
test), so the piece page has one sliders icon and one drawer. Next: 4 (shared
`ui/` primitives).

### 1. One name per concept (S, best ratio)

**Problem:** labels change with mode and screen.
- Homework: "Homework" for members, "Assignments" for admins, "Homework" again
  in page visibility.
- Pieces: "Rehearsal Tracks" for members, "Tracks" for admins, "Library" on
  Home, "+ Upload track" for what are pieces.
- About: "Info" for members, "Settings" for admins (whose first card is also
  titled SETTINGS), "About" in page visibility. The gear drawer is also called
  Settings.
- View toggle: "Player | PDF" in Practice Setup, "Score" in the settings
  drawer, "PDF | Score" in Perform.
- Mix: "Mix" in Practice Setup, "Sound mixing" in the settings drawer.

Switching to admin renames tabs under the user's thumb, so it feels like a
different app.

**Evidence:** `group-member-Homework-PL`, `group-admin-Assignments-PL`,
`group-admin-Settings-PL`, `group-member-Info-PL`, `home-PL`,
`piece-setup-PL`, `settings-drawer-PL`, `perform-pdf-DL`.

**Change:** one label per concept everywhere (Homework, Pieces or Tracks,
About, Score/PDF, Mix). Admin mode adds tabs and edit affordances but never
renames. Call the admin tab "Group settings" so it can't be confused with the
account drawer.

**Files:** `Frontend/src/routes/groups/[id]/groupTabs.ts` (labels picked by
`mode`, around lines 108-142), `Frontend/messages/en.json` and `es.json`,
`tabs/AboutTab.svelte` (page visibility labels), `routes/piece/[id]/+page.svelte`
(`VIEW_MODE_LABELS`), `lib/components/SettingsDrawer.svelte`.

### 2. Piece page icon language (S)

**Problem:**
- The top bar hamburger opens Practice Setup, but a hamburger reads as
  navigation.
- A pencil-in-square in the top bar opens Review & edit (admins), while a
  floating pencil bottom left is the markup pen: two pencils, two unrelated
  jobs.
- Sing mode adds a sliders button that opens the same Practice Setup drawer: a
  second entry point with a different glyph.
- Bug: the floating pen draws above the drawer backdrop (z-index).

**Evidence:** `piece-listen-PL`, `piece-sing-PL`, `piece-sing-DL`,
`piece-setup-PL`, `piece-setup-DL`.

**Change:** sliders icon for Practice Setup in the top bar, and drop Sing's
extra one. Move Review & edit to a labelled admin row at the bottom of Practice
Setup (or a "more" menu). Keep the floating pen as the only pencil; fix its
z-index.

**Files:** `routes/piece/[id]/+page.svelte` (top bar around 1567-1615, pen
z-index), `lib/components/SingGame.svelte` (around 822-836).

### 3. A stable practice dock (M)

**Problem:** the dock changes shape per mode, so play moves around.
- Listen: full-width mode switch, then play, scrubber, recenter.
- Step: the mode switch shrinks to fit a "Hear others" checkbox; transport
  becomes prev / replay / next plus a "1/104" counter.
- Sing: restart, back bars, play, loop; no time labels.
- PDF view: the mode switch disappears.

**Evidence:** `piece-listen-PL`, `piece-step-PL`, `piece-sing-PL`,
`piece-pdf-PL`, `piece-listen-DL` vs `piece-sing-DL`.

**Change:** a fixed two-row dock (still slim). Row 1: Listen/Step/Sing, always
full width; extras like Hear others move to row 2 or Practice Setup. Row 2: the
mode's transport with the main action always centred in the same place. PDF
view keeps row 1 with score-only modes disabled and a hint ("Switch to Score
to Step").

**Files:** `routes/piece/[id]/+page.svelte` (bottom bar around 1800-1990 and
its CSS), `lib/components/SingGame.svelte` (transport around 895-935).

### 4. Shared UI primitives: Segmented, IconButton, TabStrip, Select (M)

**Problem:**
- `.segmented` CSS exists 4 times (`piece/[id]/+page.svelte` ~2834,
  `SingGame.svelte` ~1748, `pdf/PdfMarkupPanel.svelte` ~445, plus a voice
  prompt override), with 3 active styles: filled (practice modes), outlined
  (pen tray), tinted chip (group tabs, Log in/Register).
- `.icon-btn` is defined 5 times (piece page, SingGame, SettingsDrawer,
  EditableCard, review page).
- Navigation tabs and filter chips look identical.
- Page visibility uses unstyled native selects.

**Evidence:** `piece-pdf-pen-PL`, `piece-setup-PL`,
`group-admin-WeeklyNotes-PL`, `login-PL`, `group-admin-Settings-DL`.

**Change:** a new `Frontend/src/lib/components/ui/` with `Segmented`,
`IconButton` (label required; renders aria-label and tooltip) and `TabStrip`
(underline style, edge fade on phones); a shared select skin in `shell.css`.
Migrate the copies onto them.

### 5. Group page header: mode switch and tabs (M)

**Problem:**
- "Viewing as Member · Switch to Admin" takes a row of small text.
- On phones the tab strip is cut off with no cue (member "Info" and admin
  "Settings", the 8th tab, are off-screen).
- On desktop the content is a centred 640px column under a 1040px header, so
  left edges don't line up and forms float.

**Evidence:** `group-member-Homework-PL`, `group-admin-Teams-PL`,
`group-admin-Responsibilities-DL`, `group-admin-Settings-DL`.

**Change:** a compact Member | Admin segmented control, right-aligned on the
tab row (admins only); the underline TabStrip with edge fades; left-align
content to the header edge (forms may stay 640px max, just not centred). Header
width stays fixed.

**Files:** `routes/groups/[id]/+page.svelte`, `RoleSwitch.svelte`, `shell.css`
(`.content-narrow`, `.tab-strip`).

### 6. Calmer piece cards (S/M)

**Problem:**
- The round play button on each card looks like inline play but opens the
  player.
- Every member card repeats "Interactive player · Reference recording · PDF".
- Admin cards run to 6 lines, so 4 pieces fill two phone screens and
  "+ Upload track" falls below the fold.
- Guest cards show "Shared Dec 24" where members see the composer (breaks
  guest parity).

**Evidence:** `group-member-RehearsalTracks-PL`, `group-admin-Tracks-PL`,
`guest-join-PL`.

**Change:** the whole card is the link, with a trailing chevron. Badges only
for what's missing ("PDF only", "No recording"). Admins: status only when not
approved; tempo and Edit in a "more" menu. "+ Add piece" in the section header.
Same card for guests.

**Files:** `routes/groups/[id]/tabs/TracksTab.svelte`,
`routes/join/[code]/+page.svelte`, `shell.css` (`.track-card`).

### 7. Performance view top bar and menus (S/M)

**Problem:**
- On phones the title (which also opens the pieces menu) is crushed to
  "Re… / Ens…", and nothing shows it opens a menu. That menu also holds
  "Show director markup", "Save for offline" and help text.
- The pen has two ways in (floating pencil, labelled Draw) and, with the pen
  out, two ways out in opposite corners (floating pencil bottom left,
  "Done drawing" bottom right).

**Evidence:** `perform-pdf-PL`, `perform-pieces-menu-DL`, `perform-pdf-DL`,
`perform-pen-DL`, `perform-pen-PL`.

**Change:** a ▾ on the title. On phones, zoom and fullscreen move into a "more"
menu with director markup, offline and help; the pieces menu becomes just the
set list. Hide the floating pencil in Perform and dock the pen tray next to
"Done drawing".

**Files:** `routes/perform/[id]/+page.svelte`,
`lib/components/pdf/PdfMarkupPanel.svelte`.

### 8. Admin Settings tab structure (M)

**Problem:** 8 stacked cards (about 2,000px of phone scroll), each with its own
Save button and an italic explanation, some leaking internals ("Nothing they do
is saved to the Backend"). Page visibility is a checkbox plus a native select
per row: two controls for one decision.

**Evidence:** `group-admin-Settings-PL`, `group-admin-Settings-DL`.

**Change:** three groups: Sharing (join code and link, short link, guest
password, visibility), Group info (description, rehearsal time, resources),
Danger zone (new season). One select per page: Off / Members / Everyone. One
plain help sentence per card, not italic. Autosave with a "Saved" toast where
safe.

**Files:** `routes/groups/[id]/tabs/AboutTab.svelte`, `messages/*.json`.

## Design system

The base is good: palette tokens with derived surfaces in `app.css`, and
`.btn`, `.card`, `.tab`, `.text-link` in `shell.css`. Incohesion comes from the
big screens running their own CSS: piece page ~1,000 lines, SingGame ~880,
review page ~450, PdfMarkupPanel ~400, Perform ~255.

| Pattern | Target | Divergence today |
|---|---|---|
| Buttons | Primary, secondary, text link; one "+" convention | "+ New homework" outline, "Add a date" filled, "New role set" outline with no "+", "Add team" filled; disabled "Add a date" gives no reason |
| Segmented control | One component, filled active state | 4 copies, 3 active styles |
| Tabs vs chips | Underline for navigation, chips only for filters | Group tabs, Log in/Register, carpool direction and the "For: Soprano" filter share one chip |
| Icon buttons | `IconButton` with a required label, SVG only | 5 copies; text glyphs (✎ ⛶ ‹ › − + ✕) mixed with SVG; pen tray tools unlabelled |
| Headers | AppHeader for shell pages, one "immersive bar" for piece and Perform | Piece uses ‹ and a centred title, Perform ✕ and a left title; Login has no brand |
| Section header | Eyebrow plus a right-side action | Responsibilities and Teams use H2 plus description; Carpool puts its eyebrow outside the card |
| Form controls | One select and checkbox skin in `shell.css` | Native selects in page visibility, styled ones in drawers |
| Type scale | 5-6 size tokens plus spacing tokens | About 20 distinct `font-size` values (0.7, 0.74, 0.78, 0.8, 0.86rem…); no spacing tokens |

Suggested order: tokens and `ui/` components first, then the group tabs (cheap,
many screens), then the piece page and Perform.

## Quick wins

Home
- "Library" and its description run together on phones ("LibraryBrowse
  your…"): stack them or add a gap (`home-PL`).
- Home is nearly empty: a "Continue: Lacrimosa" row and the next set list
  would earn the space (`home-DL`).

Group tabs
- Members: "(Admin)" is plain text in brackets; use a badge. "+ Add title" is
  oddly centred (`group-admin-Members-PL`).
- Weekly notes: the new-note form is always open above an empty list;
  collapse it behind "+ New note" (`group-admin-WeeklyNotes-PL`).
- The "Known names" card explains itself at length while empty; hide it until
  there are names.
- Responsibilities: "Add a date" is disabled with no hint; add "Create a role
  set first" (`group-admin-Responsibilities-PL`).
- The Info card says "0 active assignments" while the tab is called Homework
  (`group-member-Info-PL`).

Piece page
- Practice Setup: "Make this my default" shows only under Mix though it covers
  more; the tempo value is small grey text between two big buttons, make it
  prominent (`piece-setup-PL`).
- Display options wrap ("My part + others"); shorten or stack on phones.
- Sing's headphones hint is permanent; show it once, then behind an info icon
  (`piece-sing-PL`).

Perform
- Replace the "✕" glyph with an SVG close icon (`perform-pdf-PL`).

Logged out and guest
- Login has no logo or brand row; reuse Welcome's (`login-PL`).
- No quiet "Viewing as guest · Join to save progress" line for guests
  (`guest-join-PL`).
- Guests see no set list or Perform card although Tracks is public; decide
  whether that's intended (parity).

Drawers
- The settings and Practice Setup drawers use different close-button chrome
  (`settings-drawer-PL`, `settings-drawer-DD`).
