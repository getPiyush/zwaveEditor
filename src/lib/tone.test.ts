import { describe, expect, it } from "vitest";

import { DEFAULT_FX, fullFx, fxIsActive } from "./fx";
import { compOutput, compReduction, eqResponse, formatDb, fromMidHz, sameSettings, toMidHz } from "./tone";

describe("eqResponse", () => {
  it("is flat when every band is at 0", () => {
    for (const hz of [30, 300, 3000, 15000]) expect(eqResponse(DEFAULT_FX.eq, hz)).toBeCloseTo(0, 6);
  });

  it("moves each band's own part of the spectrum", () => {
    const eq = { low: 6, mid: -8, midHz: 2000, high: 4 };
    expect(eqResponse(eq, 25)).toBeCloseTo(6, 0);
    expect(eqResponse(eq, 2000)).toBeCloseTo(-8, 0);
    expect(eqResponse(eq, 20000)).toBeCloseTo(4, 0);
  });
});

describe("compressor curve", () => {
  const comp = { threshold: -20, ratio: 4, attack: 10, release: 100, makeup: 3 };

  it("leaves quiet sounds alone and turns loud ones down by the ratio", () => {
    expect(compReduction(comp, -40)).toBe(0);
    expect(compOutput(comp, -40)).toBe(-37);
    expect(compReduction(comp, 0)).toBeCloseTo(-15);
  });

  it("bends softly through the knee", () => {
    const knee = compReduction(comp, -20);
    expect(knee).toBeLessThan(0);
    expect(knee).toBeGreaterThan(-1);
  });
});

describe("fx helpers", () => {
  it("fills in parts missing from older settings", () => {
    const old = { reverb: 0.4, delay: 0, feedback: 0.3, wet: 0.3, dry: 1, duck: 0, duckRelease: 0.5, bpm: 0 };
    const full = fullFx(old as never);
    expect(full.reverb).toBe(0.4);
    expect(full.eq).toEqual(DEFAULT_FX.eq);
    expect(full.comp.ratio).toBe(1);
  });

  it("counts the inserts as effects", () => {
    expect(fxIsActive(DEFAULT_FX)).toBe(false);
    expect(fxIsActive({ ...DEFAULT_FX, eq: { ...DEFAULT_FX.eq, high: 3 } })).toBe(true);
    expect(fxIsActive({ ...DEFAULT_FX, drive: { ...DEFAULT_FX.drive, amount: 0.3 } })).toBe(true);
    expect(fxIsActive({ ...DEFAULT_FX, comp: { ...DEFAULT_FX.comp, ratio: 3 } })).toBe(true);
  });

  it("maps the mid frequency on a log scale and formats gains", () => {
    expect(toMidHz(fromMidHz(1000))).toBe(1000);
    expect(formatDb(3)).toBe("+3.0 dB");
    expect(formatDb(-0.01)).toBe("0 dB");
    expect(sameSettings({ a: 1, m: "x" }, { a: 1.0001, m: "x" })).toBe(true);
  });
});
