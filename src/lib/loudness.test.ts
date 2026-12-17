import { describe, expect, it } from "vitest";

import type { LoudnessReading } from "../types";
import {
  curvePath,
  dbToGain,
  formatClock,
  formatDb,
  gainToDb,
  meterFraction,
  targetById,
  verdicts,
} from "./loudness";

const reading = (changes: Partial<LoudnessReading>): LoudnessReading => ({
  momentary: null,
  shortTerm: null,
  integrated: null,
  range: null,
  samplePeak: null,
  truePeak: null,
  level: null,
  clips: 0,
  seconds: 0,
  ...changes,
});

describe("loudness helpers", () => {
  it("places levels along the meter", () => {
    expect(meterFraction(null)).toBe(0);
    expect(meterFraction(-42)).toBe(0);
    expect(meterFraction(-21)).toBeCloseTo(0.5);
    expect(meterFraction(3)).toBe(1);
  });

  it("formats levels with a real minus sign", () => {
    expect(formatDb(-14.04)).toBe("−14.0");
    expect(formatDb(null)).toBe("—");
    expect(formatDb(3.25, true)).toBe("+3.3");
    expect(formatDb(-0.04, true)).toBe("0.0");
    expect(dbToGain(gainToDb(1.7))).toBeCloseTo(1.7);
    expect(gainToDb(0)).toBe(-Infinity);
    expect(formatClock(74.9)).toBe("1:14");
    expect(formatClock(5)).toBe("0:05");
  });

  it("falls back to streaming for an unknown target", () => {
    expect(targetById("club").lufs).toBe(-8);
    expect(targetById("nope").id).toBe("streaming");
  });

  it("says what a reading means, worst first", () => {
    const streaming = targetById("streaming");
    expect(verdicts(null, streaming)).toEqual([]);
    expect(verdicts(reading({ integrated: -14.6 }), streaming)).toEqual([
      { tone: "good", text: "On target for Streaming." },
    ]);

    const loud = verdicts(reading({ integrated: -9, truePeak: 0.4, clips: 12 }), streaming);
    expect(loud.map((v) => v.tone)).toEqual(["bad", "bad", "warn"]);
    expect(loud[0].text).toContain("12 samples clip");
    expect(loud[2].text).toContain("5.0 LU louder");

    const quiet = verdicts(reading({ integrated: -20, truePeak: -0.5 }), streaming);
    expect(quiet.map((v) => v.tone)).toEqual(["warn", "warn"]);
    expect(quiet[1].text).toContain("quieter than other songs");

    // A club master may peak higher than a streaming one.
    expect(verdicts(reading({ integrated: -8.2, truePeak: -0.5 }), targetById("club"))).toHaveLength(1);
  });

  it("draws the curve, broken where it falls silent", () => {
    expect(curvePath([], 100, 42)).toBe("");
    expect(curvePath([0, -42, null, -21], 30, 42)).toBe("M0.0 0.0L10.0 42.0M30.0 21.0");
  });
});
