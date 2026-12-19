// Sing-along's pitch line: where on the score to draw the singer's sung
// pitch, frame by frame, as polylines over the notation (PLAN.md's
// Sing-along scoring, S4).
//
// Pure TypeScript on plain numbers: no canvas, no DOM, no Svelte, no engine
// runtime (type-only imports, like `engineAdapter.ts`). The canvas overlay
// draws what this returns; tests build fake layouts.
//
// The rule needs no clef or key logic:
// - x follows time. During a target note, x runs linearly from that note's
//   head to the next target's head, reaching it as the note ends. When the
//   next target sits on a later system (a line break), x runs to the right
//   edge of the current system instead, so the line never jumps across.
// - y follows pitch. It is the target head's vertical centre, moved by how
//   far the sung pitch is from the target: one staff position (half a staff
//   space) per 12/7 semitones, i.e. semitones x 7/12 x half a staff space,
//   up for sharp. For a chord the nearest chord tone is the target.
// - No target sounding (a rest, before the first note, after the last), no
//   pitch, or low confidence: no point, and the line breaks there.
// - y is clamped to a band around the target head so an octave error does
//   not scribble across the neighbouring staves; clamped points are marked.
//
// Coordinates are the engine's layout space (`LaidOutScore`, CSS pixels of
// the score canvas at the layout's own scale), the same space `bounds` and
// `region` are in.

import type { NoteId, Rect } from "notation-engine";
import { frequencyToMidi, DEFAULT_A4_HZ } from "$lib/audio/pitch/notes";
import {
  DEFAULT_PITCH_SESSION_SETTINGS,
  type PitchFrame,
} from "./pitchSession";

/** The slice of an engine `LaidOutScore` the pitch line reads. Structural so
 * tests can build one without the engine. */
export interface PitchLineLayout {
  readonly staffSpacePx: number;
  readonly systems: readonly {
    readonly measureIndices: readonly number[];
    readonly staffIndex: number;
  }[];
  readonly measures: readonly {
    readonly index: number;
    readonly staffIndex: number;
    readonly region: Rect;
    readonly notes: readonly { readonly id: NoteId; readonly bounds: Rect }[];
  }[];
}

/** One drawn note of a target: its id, and its MIDI pitch, or null for a
 * rest. */
export interface PitchLineHead {
  readonly noteId: NoteId;
  readonly midi: number | null;
}

/** One of the singer's notes (or a chord, or a rest) on the playback clock.
 * Targets must be sorted by `startMs` and must not overlap. A target with no
 * pitched head is a rest: it draws nothing, but the note before it still
 * runs its x towards it. Rests may also simply be left out. */
export interface PitchLineTarget {
  readonly startMs: number;
  readonly durationMs: number;
  readonly heads: readonly PitchLineHead[];
}

/** One drawn point. `clamped`: the sung pitch was further from the target
 * than the band allows, so `y` sits on the band's edge (style it as "off the
 * chart" rather than as a real position). */
export interface PitchLinePoint {
  readonly x: number;
  readonly y: number;
  readonly timeMs: number;
  readonly clamped: boolean;
}

/**
 * A run of points to draw as one polyline.
 * - `row`: index into `layout.systems` of the staff row the points sit on
 *   (one entry per staff per system), so its `topY` and staff are at hand.
 * - `system`: the system number (0 for the first line of music), shared by
 *   every staff's row on that line. Use it to trim the line to the system
 *   being played.
 * A segment never spans two rows: it splits at gaps, at a change of row
 * (a line break, or a chord tone on another staff), and at a seek.
 */
export interface PitchLineSegment {
  readonly row: number;
  readonly system: number;
  readonly points: PitchLinePoint[];
}

export interface PitchLineOptions {
  /** Frames below this confidence draw nothing. Pitch mode's own default,
   * so the line and the tuner agree on what counts as a reading. */
  minConfidence: number;
  /** How far (staff spaces, either way) a point may sit from its target
   * head's centre. 3 shows up to about ten semitones off faithfully (an
   * octave is 3.5 spaces) while staying inside the gap to the next staff. */
  clampStaffSpaces: number;
  /** Consecutive frames further apart than this start a new segment, so a
   * stall in the mic stream shows as a break rather than a long straight
   * line. A frame earlier than the last point (a seek back) always does. */
  maxFrameGapMs: number;
  /** Concert pitch, Hz. */
  a4Hz: number;
}

export const DEFAULT_PITCH_LINE_OPTIONS: Readonly<PitchLineOptions> = {
  minConfidence: DEFAULT_PITCH_SESSION_SETTINGS.minConfidence,
  clampStaffSpaces: 3,
  maxFrameGapMs: 150,
  a4Hz: DEFAULT_A4_HZ,
};

/** A staff position (line to space) is half a staff space; an octave spans
 * seven positions over twelve semitones. */
const POSITIONS_PER_SEMITONE = 7 / 12;

/** A target resolved against the layout, once, so each frame is a few
 * multiplications. `midi`, `y` and `row` are parallel, one entry per pitched
 * head the layout knows; empty for a rest or an unlaid-out target. */
interface ResolvedTarget {
  readonly startMs: number;
  readonly endMs: number;
  readonly fromX: number;
  readonly toX: number;
  readonly midi: number[];
  readonly y: number[];
  readonly row: number[];
}

interface HeadPlace {
  readonly x: number;
  readonly y: number;
  readonly row: number;
}

/**
 * The pitch line of one run, built incrementally: `push` each frame as it
 * arrives (live) or all of them in a loop (`pitchLineSegments`). Frame times
 * are on the targets' clock, already latency-corrected by the caller.
 *
 * Construction resolves every target against the layout (a pass over the
 * layout's notes); after that `push` is O(1) amortised for frames in time
 * order (a cursor walks the targets; a seek back falls back to a binary
 * search) and allocates one point, plus a segment when the line breaks.
 * Build a new one when the layout changes (zoom, resize: the `layout`
 * event), re-pushing the run's frames if the old line should survive.
 */
export class PitchLine {
  readonly #targets: ResolvedTarget[];
  readonly #rowSystem: number[];
  readonly #options: PitchLineOptions;
  readonly #halfSpace: number;
  readonly #band: number;
  readonly #segments: PitchLineSegment[] = [];
  /** The segment the next point may extend, or null after a break. */
  #open: PitchLineSegment | null = null;
  #cursor = 0;

  constructor(
    layout: PitchLineLayout,
    targets: readonly PitchLineTarget[],
    options: Partial<PitchLineOptions> = {},
  ) {
    this.#options = { ...DEFAULT_PITCH_LINE_OPTIONS, ...options };
    this.#halfSpace = layout.staffSpacePx / 2;
    this.#band = this.#options.clampStaffSpaces * layout.staffSpacePx;

    // System number per row: rows come in system order, one per staff, so
    // a staff's nth row is on system n.
    const perStaff = new Map<number, number>();
    this.#rowSystem = layout.systems.map((row) => {
      const n = perStaff.get(row.staffIndex) ?? 0;
      perStaff.set(row.staffIndex, n + 1);
      return n;
    });

    // Which row holds each (staff, measure), and each row's right edge:
    // the right of its last measure's region.
    const rowOf = new Map<string, number>();
    layout.systems.forEach((row, r) => {
      for (const m of row.measureIndices)
        rowOf.set(`${row.staffIndex}:${m}`, r);
    });
    const rowRight: number[] = layout.systems.map(() => -Infinity);
    const heads = new Map<NoteId, HeadPlace>();
    for (const measure of layout.measures) {
      const row = rowOf.get(`${measure.staffIndex}:${measure.index}`);
      if (row === undefined) continue;
      rowRight[row] = Math.max(
        rowRight[row],
        measure.region.x + measure.region.width,
      );
      // A head's bounds are its notehead glyph's box, padded evenly, so
      // the box centre is the head centre: on its staff line or space.
      for (const note of measure.notes) {
        const b = note.bounds;
        heads.set(note.id, {
          x: b.x + b.width / 2,
          y: b.y + b.height / 2,
          row,
        });
      }
    }

    // Each target's anchor: its leftmost laid-out head (rests included),
    // so x stays put for a chord whose second sits on the far side of
    // the stem.
    const anchors = targets.map((target) => {
      let anchor: HeadPlace | null = null;
      for (const head of target.heads) {
        const place = heads.get(head.noteId);
        if (place && (!anchor || place.x < anchor.x)) anchor = place;
      }
      return anchor;
    });

    this.#targets = targets.map((target, i) => {
      const anchor = anchors[i];
      const midi: number[] = [];
      const y: number[] = [];
      const row: number[] = [];
      let fromX = 0;
      let toX = 0;
      if (anchor) {
        for (const head of target.heads) {
          const place = heads.get(head.noteId);
          if (head.midi === null || !place) continue;
          midi.push(head.midi);
          y.push(place.y);
          row.push(place.row);
        }
        fromX = anchor.x;
        const next = i + 1 < anchors.length ? anchors[i + 1] : null;
        const sameSystem =
          next !== null &&
          this.#rowSystem[next.row] === this.#rowSystem[anchor.row];
        toX = sameSystem ? next.x : Math.max(anchor.x, rowRight[anchor.row]);
      }
      return {
        startMs: target.startMs,
        endMs: target.startMs + target.durationMs,
        fromX,
        toX,
        midi,
        y,
        row,
      };
    });
  }

  /** Every segment so far, oldest first. The last one may still grow. */
  get segments(): readonly PitchLineSegment[] {
    return this.#segments;
  }

  /** Forgets every point (a new run over the same score and layout). */
  clear(): void {
    this.#segments.length = 0;
    this.#open = null;
    this.#cursor = 0;
  }

  /** Feeds one frame. Returns the point it added (to the last of
   * `segments`, which is a new segment when the line broke before it), or
   * null for a gap. A gap also ends the current segment. */
  push(frame: PitchFrame): PitchLinePoint | null {
    const options = this.#options;
    const t = frame.timeMs;
    const usable =
      frame.frequency !== null &&
      Number.isFinite(frame.frequency) &&
      frame.frequency > 0 &&
      frame.confidence >= options.minConfidence;
    const target = usable ? this.#targetAt(t) : null;
    if (!target || target.midi.length === 0) {
      this.#open = null;
      return null;
    }

    const sung = frequencyToMidi(frame.frequency!, options.a4Hz);
    let k = 0;
    for (let j = 1; j < target.midi.length; j++) {
      if (Math.abs(sung - target.midi[j]) < Math.abs(sung - target.midi[k]))
        k = j;
    }
    const headY = target.y[k];
    const row = target.row[k];

    const span = target.endMs - target.startMs;
    const fraction = span > 0 ? (t - target.startMs) / span : 0;
    const x = target.fromX + (target.toX - target.fromX) * fraction;

    let y =
      headY -
      (sung - target.midi[k]) * POSITIONS_PER_SEMITONE * this.#halfSpace;
    let clamped = false;
    if (y < headY - this.#band) {
      y = headY - this.#band;
      clamped = true;
    } else if (y > headY + this.#band) {
      y = headY + this.#band;
      clamped = true;
    }

    const point: PitchLinePoint = { x, y, timeMs: t, clamped };
    let open = this.#open;
    if (open) {
      const last = open.points[open.points.length - 1];
      if (
        open.row !== row ||
        t < last.timeMs ||
        t - last.timeMs > options.maxFrameGapMs
      )
        open = null;
    }
    if (!open) {
      open = { row, system: this.#rowSystem[row], points: [] };
      this.#segments.push(open);
      this.#open = open;
    }
    open.points.push(point);
    return point;
  }

  /** The target sounding at `t` (start inclusive, end exclusive), or null. */
  #targetAt(t: number): ResolvedTarget | null {
    const targets = this.#targets;
    if (targets.length === 0) return null;
    let i = this.#cursor;
    if (targets[i].startMs > t) {
      // A seek back: binary search for the last target starting at or
      // before t.
      let lo = 0;
      let hi = i - 1;
      i = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (targets[mid].startMs <= t) {
          i = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      if (i < 0) return null;
    } else {
      while (i + 1 < targets.length && targets[i + 1].startMs <= t) i++;
    }
    this.#cursor = i;
    return t < targets[i].endMs ? targets[i] : null;
  }
}

/** The whole pitch line of a run in one go: `PitchLine` fed every frame. */
export function pitchLineSegments(
  layout: PitchLineLayout,
  targets: readonly PitchLineTarget[],
  frames: Iterable<PitchFrame>,
  options: Partial<PitchLineOptions> = {},
): readonly PitchLineSegment[] {
  const line = new PitchLine(layout, targets, options);
  for (const frame of frames) line.push(frame);
  return line.segments;
}

/**
 * Pitch line targets from a step sequence (`buildStepSequence`).
 * - `midiOf`: a note's MIDI pitch, null for a rest (e.g.
 *   `midiPitchForEngineNote` over the score's notes).
 * - `msAt`: playback time of a position in whole notes from the score start.
 *
 * A target lasts until the next step starts (so a tied note covers its
 * continuation, which is not a step of its own), and the last one for its
 * written duration. Build the steps with `includeRests: true`, or a note
 * followed by a rest would stretch over the rest.
 */
export function pitchLineTargets(
  steps: readonly {
    readonly wholes: number;
    readonly durationWholes: number;
    readonly noteIds: readonly NoteId[];
  }[],
  midiOf: (noteId: NoteId) => number | null,
  msAt: (wholes: number) => number,
): PitchLineTarget[] {
  return steps.map((step, i) => {
    const startMs = msAt(step.wholes);
    const endWholes =
      i + 1 < steps.length
        ? steps[i + 1].wholes
        : step.wholes + step.durationWholes;
    return {
      startMs,
      durationMs: msAt(endWholes) - startMs,
      heads: step.noteIds.map((noteId) => ({ noteId, midi: midiOf(noteId) })),
    };
  });
}
