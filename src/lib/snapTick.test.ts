import { describe, expect, it } from "vitest";

import { shouldTick } from "./snapTick";

describe("shouldTick", () => {
  it("ticks when a drag lands on a snap", () => {
    expect(shouldTick(null, "grid")).toBe(true);
    expect(shouldTick(null, "edge")).toBe(true);
  });

  it("ticks when the snap changes from the grid to an edge or back", () => {
    expect(shouldTick("grid", "edge")).toBe(true);
    expect(shouldTick("edge", "grid")).toBe(true);
  });

  it("stays quiet while the snap does not change, or when it lets go", () => {
    expect(shouldTick("grid", "grid")).toBe(false);
    expect(shouldTick("edge", "edge")).toBe(false);
    expect(shouldTick("edge", null)).toBe(false);
    expect(shouldTick(null, null)).toBe(false);
  });
});
