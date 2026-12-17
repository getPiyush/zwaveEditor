import { describe, expect, it } from "vitest";

import { changeDivision, resizeRow, rowBars, stepsPerBar, synthRow } from "./beat";

const lit = (steps: boolean[]) => steps.flatMap((on, i) => (on ? [i] : []));

describe("step divisions", () => {
  it("counts steps per bar on each grid", () => {
    expect(stepsPerBar({})).toBe(16);
    expect(stepsPerBar({ division: "thirtySecond" })).toBe(32);
    expect(stepsPerBar({ division: "sixteenthTriplet" })).toBe(24);
    expect(stepsPerBar({ division: "eighthTriplet" })).toBe(12);
  });

  it("keeps steps in time when the grid gets finer", () => {
    const row = { ...synthRow("closedHat", [0, 2, 5]), velocities: [0.5, null, null, null, null, 0.3, ...Array(10).fill(null)] };
    const { changes, moved, dropped } = changeDivision(row, "thirtySecond");
    expect(lit(changes.steps)).toEqual([0, 4, 10]);
    expect(changes.velocities?.[10]).toBe(0.3);
    expect(changes.division).toBe("thirtySecond");
    expect([moved, dropped]).toEqual([0, 0]);
    expect(rowBars({ ...row, ...changes })).toBe(1);
  });

  it("moves steps to the nearest triplet and merges those that collide", () => {
    // Sixteenths 0, 4, 6 and 7 on eighth triplets (3 a beat): 0 and 4 sit
    // on beats, 6 (half a beat in) rounds to 5, and 7 rounds to 5 as well.
    const row = synthRow("closedHat", [0, 4, 6, 7]);
    const { changes, moved, dropped } = changeDivision(row, "eighthTriplet");
    expect(changes.steps).toHaveLength(12);
    expect(lit(changes.steps)).toEqual([0, 3, 5]);
    expect(moved).toBe(2);
    expect(dropped).toBe(1);

    // Back to sixteenths: the usual grid isn't written out.
    const back = changeDivision({ ...row, ...changes }, "sixteenth");
    expect(back.changes.division).toBeUndefined();
    expect(lit(back.changes.steps)).toEqual([0, 4, 7]);
  });

  it("carries notes and keeps the row's length in bars", () => {
    const row = { ...synthRow("piano", [0, 16]), ...resizeRow(synthRow("piano", [0]), 2) };
    row.steps[16] = true;
    row.stepNotes = Array(32).fill(null);
    row.stepNotes[16] = 64;
    const { changes } = changeDivision(row, "sixteenthTriplet");
    expect(changes.steps).toHaveLength(48);
    expect(lit(changes.steps)).toEqual([0, 24]);
    expect(changes.stepNotes?.[24]).toBe(64);
  });

  it("resizes a row in its own bars", () => {
    const row = { ...synthRow("closedHat", []), ...changeDivision(synthRow("closedHat", [0]), "thirtySecond").changes };
    const grown = resizeRow(row, 2);
    expect(grown.steps).toHaveLength(64);
    expect(lit(grown.steps)).toEqual([0, 32]);
  });
});
