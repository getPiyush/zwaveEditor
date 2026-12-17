import { describe, expect, it } from "vitest";

import { automatedParams, formatValue, laneOf, valueAt, withLane } from "./automation";
import { DEFAULT_FX } from "./fx";

describe("automation lanes", () => {
  it("add, replace and remove a lane without touching the others", () => {
    let fx = withLane(undefined, "volume", [{ time: 2, value: 0 }, { time: 0, value: 1 }]);
    expect(laneOf(fx, "volume").map((p) => p.time)).toEqual([0, 2]);
    fx = withLane(fx, "lowpass", [{ time: 0, value: 0.2 }]);
    expect(automatedParams(fx).sort()).toEqual(["lowpass", "volume"]);
    fx = withLane(fx, "volume", []);
    expect(automatedParams(fx)).toEqual(["lowpass"]);
    expect(fx.reverb).toBe(DEFAULT_FX.reverb);
  });

  it("slope between points and hold past the ends, as the engine does", () => {
    const points = [{ time: 1, value: 1 }, { time: 3, value: 0 }];
    expect(valueAt("volume", points, 0)).toBe(1);
    expect(valueAt("volume", points, 2)).toBeCloseTo(0.5);
    expect(valueAt("volume", points, 5)).toBe(0);
    expect(valueAt("highpass", [], 1)).toBe(0);
    expect(valueAt("lowpass", [], 1)).toBe(1);
  });

  it("read as levels and cutoffs", () => {
    expect(formatValue("volume", 0.5)).toBe("50%");
    expect(formatValue("volume", 0)).toBe("silent");
    expect(formatValue("lowpass", 1)).toBe("open");
    expect(formatValue("lowpass", 0)).toBe("40 Hz");
    expect(formatValue("highpass", 0)).toBe("off");
    expect(formatValue("highpass", 1)).toBe("8.0 kHz");
  });
});
