import { describe, expect, it } from "vitest";

import { resizeRow, synthRow } from "./beat";
import { accentBeats, humanize, quantizeVelocity, velocityAt, withVelocity } from "./velocity";

const row = (on: number[]) => synthRow("snare", on);

describe("step velocity", () => {
  it("defaults to full strength and keeps plain rows plain", () => {
    const r = row([0, 4]);
    expect(velocityAt(r, 0)).toBe(1);
    expect(withVelocity(r, 0, 1).velocities).toBeUndefined();
  });

  it("stores softer steps in 5% steps, never silent", () => {
    const r = { ...row([0, 4]), ...withVelocity(row([0, 4]), 4, 0.33) };
    expect(velocityAt(r, 4)).toBe(0.35);
    expect(quantizeVelocity(0)).toBe(0.05);
    expect(quantizeVelocity(1.4)).toBe(1);
  });

  it("accents the beats and leaves the steps between softer", () => {
    const r = { ...row([0, 2, 4, 6]), ...accentBeats(row([0, 2, 4, 6]), 0.6) };
    expect([0, 2, 4, 6].map((i) => velocityAt(r, i))).toEqual([1, 0.6, 1, 0.6]);
    expect(velocityAt(r, 1)).toBe(1);
  });

  it("humanizes within the amount, on lit steps only", () => {
    let toggle = false;
    const random = () => ((toggle = !toggle) ? 0 : 1);
    const r = { ...row([0, 1]), ...humanize(row([0, 1]), 0.2, random) };
    expect(velocityAt(r, 0)).toBe(0.8);
    expect(velocityAt(r, 1)).toBe(1);
    expect(r.velocities?.[5] ?? null).toBeNull();
  });

  it("repeat when a row grows", () => {
    const r = { ...row([0]), ...withVelocity(row([0]), 0, 0.5) };
    const grown = { ...r, ...resizeRow(r, 2) };
    expect(velocityAt(grown, 16)).toBe(0.5);
  });
});
