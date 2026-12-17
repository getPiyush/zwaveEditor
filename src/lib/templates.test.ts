import { describe, expect, it } from "vitest";

import { STEPS_PER_BAR } from "./beat";
import { GENRES, genre, partSections, planTemplate } from "./templates";

describe("partSections", () => {
  const song = [
    { name: "Intro" as const, bars: 8 },
    { name: "Build" as const, bars: 8 },
    { name: "Drop" as const, bars: 16 },
    { name: "Outro" as const, bars: 8 },
  ];

  it("merges neighbouring stretches and rests where the part doesn't play", () => {
    expect(partSections(song, ["Drop"])).toEqual([{ bars: 16, rest: true }, { bars: 16 }, { bars: 8, rest: true }]);
    expect(partSections(song, ["Intro", "Build"])).toEqual([{ bars: 16 }, { bars: 24, rest: true }]);
  });

  it("needs no sections for a part that plays throughout", () => {
    expect(partSections(song, ["Intro", "Build", "Drop", "Outro"])).toBeUndefined();
  });
});

describe("planTemplate", () => {
  for (const g of GENRES) {
    it(`lays out ${g.label} as a playable song`, () => {
      const plan = planTemplate(g, g.key);
      expect(plan.bpm).toBe(g.bpm);
      expect(plan.bars).toBe(g.sections.reduce((sum, s) => sum + s.bars, 0));
      expect(plan.markers.map((m) => m.name)).toEqual(g.sections.map((s) => s.name));
      expect(plan.parts.length).toBeGreaterThanOrEqual(4);
      for (const { name, pattern } of plan.parts) {
        expect(pattern.bars, name).toBe(plan.bars);
        if (pattern.sections) expect(pattern.sections.reduce((sum, s) => sum + s.bars, 0), name).toBe(plan.bars);
        expect(pattern.rows.length, name).toBeGreaterThan(0);
        expect(pattern.rows.length, name).toBeLessThanOrEqual(12);
        for (const row of pattern.rows) {
          expect(row.steps.length % STEPS_PER_BAR, name).toBe(0);
          expect(row.steps.length / STEPS_PER_BAR, name).toBeLessThanOrEqual(8);
          expect(row.steps.some(Boolean), name).toBe(true);
        }
      }
      // A riser fills each build, ending where the next section starts.
      const builds = plan.markers.filter((m) => m.name === "Build");
      expect(plan.transitions.map((t) => t.bar)).toEqual(builds.map((b) => b.bar));
    });
  }

  it("follows the key it is given", () => {
    const house = genre("house")!;
    const inA = planTemplate(house, { root: 9, minor: true });
    const inC = planTemplate(house, { root: 0, minor: true });
    const bass = (plan: typeof inA) => plan.parts.find((p) => p.name === "Bass")!.pattern.rows[0].stepNotes!.find((n) => n !== null)!;
    expect(bass(inA) % 12).toBe(9);
    expect(bass(inC) % 12).toBe(0);
  });

  it("only drops the beat in the drop", () => {
    const plan = planTemplate(genre("trance")!, { root: 9, minor: true });
    const saws = plan.parts.find((p) => p.name === "Supersaws")!;
    expect(saws.pattern.sections).toEqual([{ bars: 40, rest: true }, { bars: 16 }, { bars: 8, rest: true }]);
    expect(saws.fx?.duck).toBeGreaterThan(0);
  });
});
