import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
// The real engine, statically: fine in a test (the app only ever loads it
// lazily, see `engineAdapter.ts`'s file comment).
import { createOnsetIndex, importMusicXml, layoutScore } from "notation-engine";
import { midiPitchForEngineNote } from "$lib/components/score/engineAdapter";
import { midiToFrequency } from "$lib/audio/pitch/notes";
import type { PitchFrame } from "./pitchSession";
import { buildStepSequence } from "./stepSequence";
import {
  PitchLine,
  pitchLineSegments,
  pitchLineTargets,
  type PitchLineLayout,
  type PitchLineTarget,
} from "./pitchLine";

const SPACE = 10;
// One semitone sharp moves a point up this far: 7/12 of half a space.
const SEMITONE_PX = (7 / 12) * (SPACE / 2);

/** A notehead centred on (cx, cy), padded the way the engine pads them. */
function head(id: string, cx: number, cy: number) {
  return { id, bounds: { x: cx - 8, y: cy - 7, width: 16, height: 14 } };
}

// Two systems, two staves. System 0 holds measures 0 and 1 (x 0 to 400),
// system 1 holds measure 2 (x 0 to 300), lower down. The singer's part is
// staff 0; staff 1 only has to exist so rows and systems differ.
const LAYOUT: PitchLineLayout = {
  staffSpacePx: SPACE,
  systems: [
    { measureIndices: [0, 1], staffIndex: 0 },
    { measureIndices: [0, 1], staffIndex: 1 },
    { measureIndices: [2], staffIndex: 0 },
    { measureIndices: [2], staffIndex: 1 },
  ],
  measures: [
    {
      index: 0,
      staffIndex: 0,
      region: { x: 0, y: 60, width: 200, height: 80 },
      notes: [head("a", 25, 100), head("b", 125, 95)],
    },
    {
      index: 1,
      staffIndex: 0,
      region: { x: 200, y: 60, width: 200, height: 80 },
      notes: [
        head("r", 225, 100),
        head("c", 300, 90),
        head("d1", 350, 100),
        head("d2", 350, 82.5),
      ],
    },
    {
      index: 0,
      staffIndex: 1,
      region: { x: 0, y: 160, width: 200, height: 80 },
      notes: [],
    },
    {
      index: 1,
      staffIndex: 1,
      region: { x: 200, y: 160, width: 200, height: 80 },
      notes: [],
    },
    {
      index: 2,
      staffIndex: 0,
      region: { x: 0, y: 260, width: 300, height: 80 },
      notes: [head("e", 50, 300)],
    },
    {
      index: 2,
      staffIndex: 1,
      region: { x: 0, y: 360, width: 300, height: 80 },
      notes: [],
    },
  ],
};

// a (C4) and b (D4) in measure 0, a rest, c (E4), then a C4/G4 chord ending
// system 0, and e (F4) alone on system 1.
const TARGETS: PitchLineTarget[] = [
  { startMs: 0, durationMs: 500, heads: [{ noteId: "a", midi: 60 }] },
  { startMs: 500, durationMs: 500, heads: [{ noteId: "b", midi: 62 }] },
  { startMs: 1000, durationMs: 500, heads: [{ noteId: "r", midi: null }] },
  { startMs: 1500, durationMs: 500, heads: [{ noteId: "c", midi: 64 }] },
  {
    startMs: 2000,
    durationMs: 1000,
    heads: [
      { noteId: "d1", midi: 60 },
      { noteId: "d2", midi: 67 },
    ],
  },
  { startMs: 3000, durationMs: 1000, heads: [{ noteId: "e", midi: 65 }] },
];

function frame(
  timeMs: number,
  midi: number | null,
  confidence = 1,
): PitchFrame {
  return {
    timeMs,
    frequency: midi === null ? null : midiToFrequency(midi),
    confidence,
  };
}

function pointAt(timeMs: number, midi: number | null, confidence = 1) {
  return new PitchLine(LAYOUT, TARGETS).push(frame(timeMs, midi, confidence));
}

describe("PitchLine geometry", () => {
  it("puts an in-tune frame exactly on the note head centre", () => {
    const point = pointAt(0, 60)!;
    expect(point.x).toBeCloseTo(25, 9);
    expect(point.y).toBeCloseTo(100, 9);
    expect(point).toMatchObject({ timeMs: 0, clamped: false });
  });

  it("raises a semitone sharp by 7/12 of half a staff space, and lowers a flat one", () => {
    expect(pointAt(0, 61)!.y).toBeCloseTo(100 - SEMITONE_PX, 9);
    expect(pointAt(0, 59.5)!.y).toBeCloseTo(100 + SEMITONE_PX / 2, 9);
  });

  it("moves x by time from one head towards the next", () => {
    expect(pointAt(250, 60)!.x).toBeCloseTo(75, 9);
    expect(pointAt(125, 60)!.x).toBeCloseTo(50, 9);
    // The note before a rest runs towards the rest.
    expect(pointAt(750, 62)!.x).toBeCloseTo(175, 9);
  });

  it("runs the last note of a system to the system’s right edge, not the next system", () => {
    // The chord at x 350 ends system 0, whose last measure ends at 400.
    expect(pointAt(2500, 60)!.x).toBeCloseTo(375, 9);
    // The score's last note runs to its own system's right edge (300).
    expect(pointAt(3500, 65)!.x).toBeCloseTo(175, 9);
  });

  it("picks the closest chord tone", () => {
    expect(pointAt(2000, 67)!.y).toBeCloseTo(82.5, 9);
    expect(pointAt(2000, 61)!.y).toBeCloseTo(100 - SEMITONE_PX, 9);
    expect(pointAt(2000, 65)!.y).toBeCloseTo(82.5 + 2 * SEMITONE_PX, 9);
  });

  it("clamps an octave error to three staff spaces and marks it", () => {
    const up = pointAt(0, 72)!;
    expect(up.y).toBeCloseTo(100 - 3 * SPACE, 9);
    expect(up.clamped).toBe(true);
    const down = pointAt(0, 48)!;
    expect(down.y).toBeCloseTo(100 + 3 * SPACE, 9);
    expect(down.clamped).toBe(true);
    // Ten semitones off still shows faithfully.
    expect(pointAt(0, 70)).toMatchObject({ clamped: false });
    expect(pointAt(0, 72)!.x).toBeCloseTo(25, 9);
  });

  it("honours a custom clamp band", () => {
    const line = new PitchLine(LAYOUT, TARGETS, { clampStaffSpaces: 1 });
    expect(line.push(frame(0, 64))).toMatchObject({
      y: 100 - SPACE,
      clamped: true,
    });
  });
});

describe("PitchLine gaps", () => {
  it("draws nothing for no pitch, low confidence, a rest or no target sounding", () => {
    expect(pointAt(100, null)).toBeNull();
    expect(pointAt(100, 60, 0.5)).toBeNull();
    expect(pointAt(1200, 60)).toBeNull();
    expect(pointAt(-10, 60)).toBeNull();
    expect(pointAt(4000, 65)).toBeNull();
    expect(pointAt(100, 60, 0.8)).not.toBeNull();
  });

  it("breaks the line at a gap", () => {
    const frames = [
      frame(0, 60),
      frame(20, 60),
      frame(40, null),
      frame(60, 60),
      frame(80, 60, 0.1),
      frame(100, 60),
    ];
    const segments = pitchLineSegments(LAYOUT, TARGETS, frames);
    expect(segments.map((s) => s.points.map((p) => p.timeMs))).toEqual([
      [0, 20],
      [60],
      [100],
    ]);
  });

  it("breaks across a rest and carries on through note changes", () => {
    const frames = [
      frame(900, 62),
      frame(980, 62),
      frame(1100, null),
      frame(1500, 64),
      frame(1980, 64),
      frame(2000, 60),
    ];
    const segments = pitchLineSegments(LAYOUT, TARGETS, frames, {
      maxFrameGapMs: 1000,
    });
    expect(segments.map((s) => s.points.map((p) => p.timeMs))).toEqual([
      [900, 980],
      [1500, 1980, 2000],
    ]);
  });

  it("starts a new segment, tagged with row and system, at a line break", () => {
    const segments = pitchLineSegments(LAYOUT, TARGETS, [
      frame(2950, 60),
      frame(3000, 65),
      frame(3050, 65),
    ]);
    expect(
      segments.map((s) => ({
        row: s.row,
        system: s.system,
        n: s.points.length,
      })),
    ).toEqual([
      { row: 0, system: 0, n: 1 },
      { row: 2, system: 1, n: 2 },
    ]);
    expect(segments[1].points[0].x).toBeCloseTo(50, 9);
    expect(segments[1].points[0].y).toBeCloseTo(300, 9);
  });

  it("starts a new segment after a stalled stream or a seek back", () => {
    const line = new PitchLine(LAYOUT, TARGETS);
    for (const t of [0, 20, 300, 320]) line.push(frame(t, 60));
    // Jump ahead to e, then seek back into b (which runs from 125 to the
    // rest at 225).
    line.push(frame(3500, 65));
    const back = line.push(frame(600, 62))!;
    expect(back.x).toBeCloseTo(125 + 100 * 0.2, 9);
    expect(line.segments.map((s) => s.points.map((p) => p.timeMs))).toEqual([
      [0, 20],
      [300, 320],
      [3500],
      [600],
    ]);
  });

  it("forgets everything on clear", () => {
    const line = new PitchLine(LAYOUT, TARGETS);
    line.push(frame(3500, 65));
    line.clear();
    expect(line.segments).toEqual([]);
    expect(line.push(frame(0, 60))).not.toBeNull();
    expect(line.segments).toHaveLength(1);
  });

  it("draws nothing for a target the layout does not know", () => {
    const line = new PitchLine(LAYOUT, [
      { startMs: 0, durationMs: 100, heads: [{ noteId: "gone", midi: 60 }] },
    ]);
    expect(line.push(frame(50, 60))).toBeNull();
  });
});

describe("pitchLineTargets", () => {
  it("runs each target to the next step, the last for its written length", () => {
    const steps = [
      // A half note tied over the barline: the step itself is a half.
      { wholes: 0, durationWholes: 0.5, noteIds: ["x"] },
      { wholes: 1, durationWholes: 0.25, noteIds: ["rest"] },
      { wholes: 1.25, durationWholes: 0.25, noteIds: ["y", "z"] },
    ];
    const midi: Record<string, number | null> = {
      x: 60,
      rest: null,
      y: 64,
      z: 67,
    };
    const targets = pitchLineTargets(
      steps,
      (id) => midi[id],
      (wholes) => wholes * 2000,
    );
    expect(targets).toEqual([
      { startMs: 0, durationMs: 2000, heads: [{ noteId: "x", midi: 60 }] },
      {
        startMs: 2000,
        durationMs: 500,
        heads: [{ noteId: "rest", midi: null }],
      },
      {
        startMs: 2500,
        durationMs: 500,
        heads: [
          { noteId: "y", midi: 64 },
          { noteId: "z", midi: 67 },
        ],
      },
    ]);
  });
});

describe("PitchLine on a real engine layout", () => {
  // Public-domain demo piece: SATB on one staff each, then piano.
  const score = importMusicXml(
    readFileSync(
      new URL(
        "../../../static/fixtures/demo/Mozart_Lacrymosa_from_Requiem_SATB_with_piano.musicxml",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const layout = layoutScore(score, { systemWidthPx: 900 });
  const steps = buildStepSequence(score, createOnsetIndex(score), {
    staves: [0],
    includeRests: true,
  });
  const notes = new Map(
    score.staves
      .flatMap((staff) => staff.measures.flatMap((m) => m.notes))
      .map((n) => [n.id, n]),
  );
  const msAt = (wholes: number) => wholes * 2000;
  const targets = pitchLineTargets(
    steps,
    (id) => midiPitchForEngineNote(notes.get(id)!),
    msAt,
  );
  const bounds = new Map(
    layout.measures.flatMap((m) => m.notes).map((n) => [n.id, n.bounds]),
  );

  it("lands every in-tune note start on its soprano head, on staff 0", () => {
    const line = new PitchLine(layout, targets);
    let pitched = 0;
    for (const target of targets) {
      const pitch = target.heads[0].midi;
      const point = line.push(frame(target.startMs, pitch));
      if (pitch === null) {
        expect(point).toBeNull();
        continue;
      }
      pitched++;
      const b = bounds.get(target.heads[0].noteId)!;
      expect(point!.x).toBeCloseTo(b.x + b.width / 2, 6);
      expect(point!.y).toBeCloseTo(b.y + b.height / 2, 6);
    }
    expect(pitched).toBeGreaterThan(20);
    expect(
      line.segments.every((s) => layout.systems[s.row].staffIndex === 0),
    ).toBe(true);
    expect(new Set(line.segments.map((s) => s.system)).size).toBeGreaterThan(1);
  });

  it("never runs x past the system’s right edge at a line break", () => {
    const line = new PitchLine(layout, targets);
    for (const target of targets) {
      const pitch = target.heads[0].midi;
      if (pitch === null) continue;
      const point = line.push(
        frame(target.startMs + target.durationMs - 1, pitch),
      )!;
      const row = line.segments[line.segments.length - 1].row;
      const lastMeasure = Math.max(...layout.systems[row].measureIndices);
      const region = layout.measures.find(
        (m) => m.staffIndex === 0 && m.index === lastMeasure,
      )!.region;
      expect(point.x).toBeLessThanOrEqual(region.x + region.width);
      expect(point.x).toBeGreaterThanOrEqual(
        bounds.get(target.heads[0].noteId)!.x,
      );
    }
  });
});
