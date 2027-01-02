// UI feature flags.

/** Piece Notes, retired from the UI on 2026-12-18 for every user; the code
 * stays, and flipping this back to true restores everything. */
export const PIECE_NOTES_VISIBLE = false;

/** Score annotations (the "+" that pins a text note to a note), retired from
 * the UI on 2026-12-24 in favour of the markup pen, which now draws on the
 * engraved score too. The code and saved annotations stay; flipping this
 * back to true restores the button and the markers. */
export const ANNOTATIONS_VISIBLE = false;

/** The Trail timing slider (Settings > Advanced), hidden from the UI on
 * 2026-12-24. The sing game sets the timing by itself after a run instead;
 * flipping this back to true restores the slider. */
export const SING_TIMING_VISIBLE = false;
