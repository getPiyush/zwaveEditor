import { describe, expect, it } from "vitest";

import { canSlide, hasNoteBefore, slideAt, slideChanges, withSlide } from "./slides";
import type { PatternRow } from "../types";

const patch = { wave: "saw", voices: 1, detune: 0, width: 0.5, sub: 0, attack: 0, decay: 0, sustain: 1, release: 0.1, length: 1, cutoff: 1000, resonance: 0, envAmount: 0 } as const;

function row(steps: number[], notes: Record<number, number> = {}): PatternRow {
  return {
    id: "r",
    sound: { kind: "analog", patch: { ...patch } },
    steps: Array.from({ length: 8 }, (_, i) => steps.includes(i)),
    stepNotes: Array.from({ length: 8 }, (_, i) => notes[i] ?? null),
    gain: 1,
    note: 48,
    choke: true,
    muted: false,
  };
}

describe("slides", () => {
  it("only the synth slides", () => {
    expect(canSlide(row([0]))).toBe(true);
    expect(canSlide({ ...row([0]), sound: { kind: "synth", voice: "piano" } })).toBe(false);
  });

  it("sets and clears a step's slide, dropping an empty list", () => {
    const r = row([0, 2]);
    const on = { ...r, ...withSlide(r, 2, true) };
    expect(slideAt(on, 2)).toBe(true);
    expect(on.slides).toHaveLength(8);
    expect(withSlide(on, 2, false).slides).toBeUndefined();
  });

  it("knows which steps have a note to slide from", () => {
    const r = row([2, 5]);
    expect(hasNoteBefore(r, 2)).toBe(false);
    expect(hasNoteBefore(r, 5)).toBe(true);
  });

  it("slides wherever the note changes", () => {
    const r = row([0, 2, 4, 6], { 0: 48, 2: 48, 4: 51, 6: 46 });
    expect(slideChanges(r).slides).toEqual([false, false, false, false, true, false, true, false]);
    expect(slideChanges(row([0, 2])).slides).toBeUndefined();
  });
});
