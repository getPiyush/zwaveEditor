import { describe, expect, it } from "vitest";

import { formatGap, formatShift, gapBefore, parseGap, shiftGroup, snapMove } from "./clipSnap";

const settings = { bpm: 120, snap: "beat" as const, masterGain: 1, limiter: true };

describe("snapping a dragged beat", () => {
  it("snaps its start to the beat grid away from other tracks", () => {
    expect(snapMove(1.3, 2, [], settings, 0.1)).toEqual({ offset: 1.5, snappedTo: "grid" });
  });

  it("pulls its start onto the end of another track", () => {
    expect(snapMove(4.07, 2, [{ start: 0, end: 4.05 }], settings, 0.1)).toEqual({ offset: 4.05, snappedTo: "edge" });
  });

  it("pulls its end onto the start of another track", () => {
    expect(snapMove(5.95, 2, [{ start: 8, end: 10 }], settings, 0.1)).toEqual({ offset: 6, snappedTo: "edge" });
  });

  it("ignores edges out of reach, and never starts before zero", () => {
    expect(snapMove(5, 2, [{ start: 0, end: 4 }], settings, 0.1).snappedTo).toBe("grid");
    expect(snapMove(-1, 2, [], settings, 0.1).offset).toBe(0);
  });

  it("places it exactly when free", () => {
    expect(snapMove(1.3, 2, [{ start: 0, end: 1.31 }], settings, 0.1, true)).toEqual({ offset: 1.3, snappedTo: null });
  });
});

describe("the gap before a beat", () => {
  it("measures from the nearest track ending before it", () => {
    expect(gapBefore(6, [{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 7, end: 9 }])).toBe(2);
    expect(gapBefore(1, [{ start: 2, end: 4 }])).toBeNull();
  });

  it("reads in bars and beats", () => {
    expect(formatGap(0, 120)).toBe("no gap");
    expect(formatGap(2, 120)).toBe("1 bar");
    expect(formatGap(4.5, 120)).toBe("2 bars 1 beat");
    expect(formatGap(0.75, 120)).toBe("1.5 beats");
  });
});

describe("typing a gap", () => {
  it("reads bars, beats and bare numbers of beats", () => {
    expect(parseGap("2 bars", 120)).toBe(4);
    expect(parseGap("1 bar 2 beats", 120)).toBe(3);
    expect(parseGap("1 bar and 1 beat", 120)).toBe(2.5);
    expect(parseGap("3", 120)).toBe(1.5);
    expect(parseGap("1.5b", 120)).toBe(0.75);
    expect(parseGap("no gap", 120)).toBe(0);
  });

  it("refuses what it can't read", () => {
    expect(parseGap("", 120)).toBeNull();
    expect(parseGap("soon", 120)).toBeNull();
    expect(parseGap("2 bars later", 120)).toBeNull();
  });
});

describe("moving a group of beats", () => {
  it("moves every beat by the same amount", () => {
    expect([...shiftGroup(new Map([[1, 2], [2, 6]]), 1)]).toEqual([[1, 3], [2, 7]]);
  });

  it("stops the whole group when its first beat reaches the start", () => {
    expect([...shiftGroup(new Map([[1, 2], [2, 6]]), -5)]).toEqual([[1, 0], [2, 4]]);
  });
});

describe("formatShift", () => {
  it("says how far a dragged beat has gone, and which way", () => {
    expect(formatShift(2, 120)).toBe("+1 bar");
    expect(formatShift(-1, 120)).toBe("−2 beats");
    expect(formatShift(0, 120)).toBe("back where it was");
  });
});
