import { describe, expect, it } from "vitest";

import type { Stem, Track } from "../types";
import { mixKey, nextStemName, stemFamily, stemsUsedBy } from "./stem";

const track = (id: number, extra: Partial<Track> = {}): Track =>
  ({ clip: { id, version: 0 }, gain: 1, muted: false, soloed: false, inMaster: true, offset: 0, ...extra }) as Track;

// a holds b, b holds c; d stands alone.
const stems: Stem[] = [
  { id: "a", name: "Stem 1", tracks: [track(1), track(2, { stemId: "b" })] },
  { id: "b", name: "Stem 2", tracks: [track(3, { stemId: "c" })] },
  { id: "c", name: "Inner", tracks: [track(4)] },
  { id: "d", name: "Other", tracks: [track(5)] },
];

describe("stems", () => {
  it("finds every stem nested inside a stem, at any depth", () => {
    expect([...stemFamily("a", stems)].sort()).toEqual(["a", "b", "c"]);
    expect([...stemFamily("c", stems)]).toEqual(["c"]);
  });

  it("does not loop forever on a stem that contains itself", () => {
    const looped: Stem[] = [{ id: "x", name: "X", tracks: [track(1, { stemId: "x" })] }];
    expect([...stemFamily("x", looped)]).toEqual(["x"]);
  });

  it("keeps only the stems a set of tracks is made of, as a project saves them", () => {
    const used = stemsUsedBy([track(9, { stemId: "b" }), track(10)], stems);
    expect(used.map((s) => s.id)).toEqual(["b", "c"]);
  });

  it("picks the next free name", () => {
    expect(nextStemName([])).toBe("Stem 1");
    expect(nextStemName(stems)).toBe("Stem 5");
    expect(nextStemName([{ id: "z", name: "Stem 2", tracks: [] }])).toBe("Stem 3");
  });

  it("changes its mix key for what changes the sound, and only that", () => {
    const tracks = [track(1), track(2)];
    const key = mixKey(tracks);
    expect(mixKey([track(1), track(2)])).toBe(key);
    expect(mixKey([track(1, { gain: 0.5 }), track(2)])).not.toBe(key);
    expect(mixKey([track(1, { clip: { id: 1, version: 1 } as never }), track(2)])).not.toBe(key);
    expect(mixKey([track(1, { patternId: "p" }), track(2)])).toBe(key);
  });
});
