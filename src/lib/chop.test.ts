import { describe, expect, it } from "vitest";

import { chopPattern, chopRow, cleanSlices, fitFactor, gridSlices, guessBeats, impliedBpm } from "./chop";

const lit = (steps: boolean[]) => steps.flatMap((on, i) => (on ? [i] : []));

describe("chopping loops", () => {
  it("guesses a loop's length from the session tempo", () => {
    // Two seconds is a bar at 120, two bars at 240 or half a bar at 60.
    expect(impliedBpm(2, 4)).toBe(120);
    expect(guessBeats(2, 120)).toBe(4);
    expect(guessBeats(2, 128)).toBe(4);
    // A 90 BPM two-bar loop in a 120 BPM session is still two bars.
    expect(guessBeats(16 * (60 / 90) / 2, 120)).toBe(8);
    expect(guessBeats(0.5, 120)).toBe(1);
  });

  it("works out the stretch that fits a loop to a tempo", () => {
    // A bar at 120 (2 s) played at 128 is shorter.
    expect(fitFactor(2, 4, 128)).toBeCloseTo(0.9375);
    expect(fitFactor(2, 4, 120)).toBe(1);
  });

  it("cuts even slices, at most 64", () => {
    expect(gridSlices(2, 4, 1)).toEqual([0, 0.5, 1, 1.5]);
    expect(gridSlices(8, 32, 4)).toHaveLength(64);
  });

  it("tidies detected slices", () => {
    expect(cleanSlices([0.5, 0.25, 0.5, -1, 3, NaN], 2)).toEqual([0, 0.25, 0.5]);
    expect(cleanSlices(Array.from({ length: 80 }, (_, i) => i / 100), 1)).toHaveLength(64);
  });

  it("lays the slices out where they fall, each step playing its slice", () => {
    // A bar with hits on beats 1 and 2, the "and" of 3 and a little late on 4.
    const { row, bars } = chopRow({ path: "loop.wav", name: "loop", seconds: 2, beats: 4, slices: [0, 0.5, 1.25, 1.53] });
    expect(bars).toBe(1);
    expect(lit(row.steps)).toEqual([0, 4, 10, 12]);
    expect(row.stepNotes?.filter((n) => n !== null)).toEqual([0, 1, 2, 3]);
    expect(row.sound).toEqual({ kind: "sample", path: "loop.wav", name: "loop", slices: [0, 0.5, 1.25, 1.53] });
    expect(row.choke).toBe(true);
  });

  it("repeats a loop shorter than a bar and caps a long one at eight bars", () => {
    const half = chopRow({ path: "a", name: "a", seconds: 1, beats: 2, slices: [0, 0.5] });
    expect(lit(half.row.steps)).toEqual([0, 4, 8, 12]);
    expect(half.row.stepNotes?.filter((n) => n !== null)).toEqual([0, 1, 0, 1]);

    const long = chopRow({ path: "a", name: "a", seconds: 32, beats: 64, slices: [0, 16] });
    expect(long.bars).toBe(8);
    expect(lit(long.row.steps)).toEqual([0]);

    const pattern = chopPattern({ path: "a", name: "a", seconds: 4, beats: 8, slices: [0] }, 126);
    expect(pattern.bpm).toBe(126);
    expect(pattern.bars).toBe(2);
  });
});
