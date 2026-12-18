import { describe, expect, it } from "vitest";

import { formatLength, parseLength } from "./beat";
import {
  appendSection,
  canRemoveSection,
  lengthOf,
  removeSection,
  resizeSection,
  resizeSectionStart,
  sameSections,
  sectionStarts,
  shiftSection,
  sectionsOf,
  splitSection,
  toggleSection,
} from "./sections";

const play = (bars: number) => ({ bars });
const gap = (bars: number) => ({ bars, rest: true });

describe("pattern stretches", () => {
  it("reads a plain length as one playing stretch", () => {
    expect(sectionsOf({ bars: 4 })).toEqual([play(4)]);
    expect(sectionsOf({ bars: 5, sections: [play(2), gap(3)] })).toEqual([play(2), gap(3)]);
  });

  it("stores one playing stretch as a plain length and merges neighbouring gaps", () => {
    expect(lengthOf([play(4)], 200)).toEqual({ bars: 4 });
    expect(lengthOf([play(2), gap(1), gap(2), play(3)], 200)).toEqual({
      bars: 8,
      sections: [play(2), gap(3), play(3)],
    });
  });

  it("keeps two playing stretches apart, since each starts from the top", () => {
    expect(lengthOf([play(4), play(4)], 200)).toEqual({ bars: 8, sections: [play(4), play(4)] });
  });

  it("refuses a length where nothing plays or that runs too long", () => {
    expect(lengthOf([gap(4)], 200)).toBeNull();
    expect(lengthOf([play(150), gap(60)], 200)).toBeNull();
  });

  it("round-trips through the typed form", () => {
    const typed = "24gap+16+16gap+16+8gap";
    const parsed = parseLength(typed)!;
    const stored = lengthOf(sectionsOf(parsed), 200)!;
    expect(formatLength(stored)).toBe(typed);
  });

  it("finds where each stretch starts", () => {
    expect(sectionStarts([gap(2), play(4), gap(1)])).toEqual([0, 2, 6]);
  });

  it("resizes a stretch to at least a bar and within the limit", () => {
    expect(resizeSection([play(4), gap(2)], 1, 0, 200)).toEqual([play(4), gap(1)]);
    expect(resizeSection([play(4), gap(2)], 1, 300, 10)).toEqual([play(4), gap(6)]);
  });

  it("toggles a stretch between playing and a gap, but never silences the pattern", () => {
    expect(toggleSection([play(4), gap(2)], 1)).toEqual([play(4), play(2)]);
    expect(toggleSection([play(4), gap(2)], 0)).toEqual([play(4), gap(2)]);
  });

  it("removes any stretch except the last one that plays", () => {
    expect(canRemoveSection([play(4), gap(2)], 0)).toBe(false);
    expect(removeSection([play(4), gap(2)], 1)).toEqual([play(4)]);
    expect(removeSection([play(4), gap(2), play(1)], 0)).toEqual([gap(2), play(1)]);
  });

  it("splits a stretch at a bar inside it", () => {
    expect(splitSection([play(4)], 0, 1)).toEqual([play(1), play(3)]);
    expect(splitSection([play(4)], 0, 4)).toEqual([play(4)]);
  });

  it("appends a stretch, shortened to fit", () => {
    expect(appendSection([play(4)], true, 2, 200)).toEqual([play(4), gap(2)]);
    expect(appendSection([play(4)], false, 8, 6)).toEqual([play(4), play(2)]);
    expect(appendSection([play(6)], false, 8, 6)).toEqual([play(6)]);
  });
});

describe("positioning stretches", () => {
  it("moves a playing stretch later, the gaps either side making room", () => {
    expect(shiftSection([gap(2), play(4), gap(4), play(2)], 1, 3, 200)).toEqual({
      list: [gap(5), play(4), gap(1), play(2)],
      index: 1,
    });
  });

  it("closes the gap after it and then pushes what follows along", () => {
    expect(shiftSection([play(4), gap(2), play(2)], 0, 3, 200)).toEqual({
      list: [gap(3), play(4), play(2)],
      index: 1,
    });
  });

  it("moves earlier only as far as the gap before it, leaving a gap at the end", () => {
    expect(shiftSection([gap(2), play(4)], 1, -5, 200)).toEqual({ list: [play(4), gap(2)], index: 0 });
  });

  it("opens a gap ahead of a plain beat moved later", () => {
    expect(shiftSection([play(4)], 0, 2, 200)).toEqual({ list: [gap(2), play(4)], index: 1 });
  });

  it("leaves gaps where they are when one is dragged", () => {
    const list = [play(4), gap(2)];
    expect(shiftSection(list, 1, 2, 200).list).toBe(list);
  });

  it("moves a stretch's start, the one before it taking up the difference", () => {
    expect(resizeSectionStart([gap(2), play(4)], 1, -2)).toEqual({ list: [play(6)], index: 0 });
    expect(resizeSectionStart([play(4), play(4)], 1, 2)).toEqual({ list: [play(6), play(2)], index: 1 });
    expect(resizeSectionStart([play(4)], 0, 1)).toEqual({ list: [gap(1), play(3)], index: 1 });
  });

  it("keeps every playing stretch at least a bar long", () => {
    expect(resizeSectionStart([play(4), play(4)], 1, 9).list).toEqual([play(7), play(1)]);
    expect(resizeSectionStart([play(4), play(4)], 1, -9).list).toEqual([play(1), play(7)]);
  });

  it("tells unchanged lists apart from changed ones", () => {
    expect(sameSections([play(4), gap(2)], [play(4), gap(2)])).toBe(true);
    expect(sameSections([play(4)], [gap(4)])).toBe(false);
  });
});
