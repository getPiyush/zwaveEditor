import { describe, expect, it } from "vitest";

import { loopAround, loopedPosition, loopLength, regionBetween } from "./loop";
import type { BeatSettings, Marker } from "../types";

const beat: BeatSettings = { bpm: 120, snap: "beat", masterGain: 1, limiter: true };
const loop = { start: 2, end: 4 };

describe("loopedPosition", () => {
  it("goes round the loop when it started inside it", () => {
    expect(loopedPosition(3, 0.5, loop)).toBe(3.5);
    expect(loopedPosition(3, 1.5, loop)).toBeCloseTo(2.5);
    expect(loopedPosition(3, 3.5, loop)).toBeCloseTo(2.5);
  });

  it("runs on from outside it, or with no loop", () => {
    expect(loopedPosition(5, 1, loop)).toBe(6);
    expect(loopedPosition(3, 2, null)).toBe(5);
  });
});

describe("regionBetween", () => {
  it("orders and snaps the ends to the grid, unless free", () => {
    expect(regionBetween(3.1, 1.2, beat, false)).toEqual({ start: 1, end: 3 });
    expect(regionBetween(3.1, 1.2, beat, true)).toEqual({ start: 1.2, end: 3.1 });
    expect(regionBetween(3.1, 1.2, undefined, false)).toEqual({ start: 1.2, end: 3.1 });
  });
});

describe("loopAround", () => {
  const markers: Marker[] = [
    { id: "a", name: "Intro", startSecs: 0 },
    { id: "b", name: "Drop", startSecs: 8 },
  ];

  it("loops the section the time falls in", () => {
    expect(loopAround(9, markers, 16, beat)).toEqual({ start: 8, end: 16 });
  });

  it("falls back to the bar in beat mode, or nothing", () => {
    expect(loopAround(5, [], 16, beat)).toEqual({ start: 4, end: 6 });
    expect(loopAround(5, [], 16, undefined)).toBeNull();
  });
});

describe("loopLength", () => {
  it("counts bars in beat mode, seconds otherwise", () => {
    expect(loopLength({ start: 0, end: 8 }, beat)).toBe("4 bars");
    expect(loopLength({ start: 0, end: 2 }, beat)).toBe("1 bar");
    expect(loopLength({ start: 0, end: 1.5 }, undefined)).toBe("1.50 s");
  });
});
