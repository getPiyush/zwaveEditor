import { describe, expect, it } from "vitest";

import { transitionChoice, transitionStart, TRANSITIONS } from "./transition";

describe("placing a transition", () => {
  // 120 BPM: a bar is two seconds.
  const riser = transitionChoice("riser:4")!;
  const impact = transitionChoice("impact:1")!;

  it("ends a build on the bar line at the playhead", () => {
    expect(transitionStart(riser, 16, 120)).toBe(8);
    expect(transitionStart(riser, 15.2, 120)).toBe(8);
  });

  it("never starts a build before the session", () => {
    expect(transitionStart(riser, 2, 120)).toBe(0);
  });

  it("starts a landing on the playhead's bar", () => {
    expect(transitionStart(impact, 16, 120)).toBe(16);
    expect(transitionStart(impact, 17.9, 120)).toBe(16);
  });

  it("has a unique id for every choice", () => {
    const ids = TRANSITIONS.flatMap((g) => g.choices.map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
