import { describe, expect, it } from "vitest";

import { nextMarkerName, sectionColor, sections } from "./markers";

const marker = (id: string, name: string, startSecs: number) => ({ id, name, startSecs });

describe("section markers", () => {
  it("are named in the order of a typical song", () => {
    expect(nextMarkerName([])).toBe("Intro");
    expect(nextMarkerName([marker("a", "Intro", 0)])).toBe("Build");
    expect(nextMarkerName(Array.from({ length: 12 }, (_, i) => marker(String(i), "x", i)))).toBe("Outro");
  });

  it("run each to the next, and the last to the end", () => {
    const list = [marker("a", "Intro", 0), marker("b", "Drop", 16)];
    expect(sections(list, 40).map((s) => s.end)).toEqual([16, 40]);
  });

  it("colour drops and builds apart", () => {
    expect(sectionColor("Drop 2")).not.toBe(sectionColor("Build"));
    expect(sectionColor("Big drop")).toBe(sectionColor("Drop"));
  });
});
