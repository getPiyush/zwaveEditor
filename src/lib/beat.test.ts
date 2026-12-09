import { describe, expect, it } from "vitest";

import {
  clampBpm,
  defaultPattern,
  floorToBar,
  formatBarBeat,
  formatLength,
  gridSeconds,
  longestPlayingBars,
  noteName,
  parseLength,
  resizeRow,
  rowBars,
  samePattern,
  snapTime,
  synthRow,
  transposeRow,
} from "./beat";

describe("the beat grid", () => {
  it("measures beats, bars and snap divisions from the tempo", () => {
    expect(gridSeconds("beat", 120)).toBe(0.5);
    expect(gridSeconds("bar", 120)).toBe(2);
    expect(gridSeconds("sixteenth", 120)).toBe(0.125);
    expect(gridSeconds("off", 120)).toBeNull();
  });

  it("snaps to the nearest line, never before zero, and leaves time alone with snap off", () => {
    const settings = { bpm: 120, snap: "beat" as const, masterGain: 1, limiter: true };
    expect(snapTime(1.26, settings)).toBe(1.5);
    expect(snapTime(1.24, settings)).toBe(1);
    expect(snapTime(-0.2, settings)).toBe(0);
    expect(snapTime(1.26, { ...settings, snap: "off" })).toBe(1.26);
  });

  it("finds the bar a time is in, keeping a time on the bar line where it is", () => {
    expect(floorToBar(3.9, 120)).toBe(2);
    expect(floorToBar(4, 120)).toBe(4);
    expect(floorToBar(3.9999999, 120)).toBe(4);
  });

  it("counts bar.beat.sixteenth from 1, as DAWs do", () => {
    expect(formatBarBeat(0, 120)).toBe("1.1.1");
    expect(formatBarBeat(0.625, 120)).toBe("1.2.2");
    expect(formatBarBeat(2, 120)).toBe("2.1.1");
    expect(formatBarBeat(-1, 120)).toBe("1.1.1");
  });

  it("keeps the tempo in range, to a tenth", () => {
    expect(clampBpm(10)).toBe(40);
    expect(clampBpm(500)).toBe(220);
    expect(clampBpm(96.44)).toBe(96.4);
    expect(clampBpm(Number.NaN)).toBe(90);
  });
});

describe("pattern lengths", () => {
  it("reads plain lengths and lengths with gaps", () => {
    expect(parseLength("4")).toEqual({ bars: 4 });
    expect(parseLength(" 2 + 3gap + 3 ")).toEqual({
      bars: 8,
      sections: [{ bars: 2 }, { bars: 3, rest: true }, { bars: 3 }],
    });
    expect(parseLength("2bars+1r")).toEqual({ bars: 3, sections: [{ bars: 2 }, { bars: 1, rest: true }] });
  });

  it("refuses what it can't read, or a pattern that is all gap", () => {
    expect(parseLength("")).toBeNull();
    expect(parseLength("0")).toBeNull();
    expect(parseLength("four")).toBeNull();
    expect(parseLength("2gap")).toBeNull();
  });

  it("writes lengths back the way they are typed, and finds the longest playing stretch", () => {
    const pattern = { bars: 8, sections: [{ bars: 2 }, { bars: 3, rest: true }, { bars: 3 }] };
    expect(formatLength(pattern)).toBe("2+3gap+3");
    expect(formatLength({ bars: 4 })).toBe("4");
    expect(longestPlayingBars(pattern)).toBe(3);
  });
});

describe("rows", () => {
  it("grows a row by repeating it and shrinks it by dropping the end", () => {
    const row = { ...synthRow("kick", [0, 4]), stepNotes: Array(16).fill(null).map((_, i) => (i === 4 ? 40 : null)) };
    const grown = resizeRow(row, 2);
    expect(grown.steps).toHaveLength(32);
    expect(grown.steps[16]).toBe(true);
    expect(grown.steps[20]).toBe(true);
    expect(grown.stepNotes?.[20]).toBe(40);
    expect(rowBars({ ...row, ...grown })).toBe(2);

    const shrunk = resizeRow({ ...row, ...grown }, 1);
    expect(shrunk.steps).toEqual(row.steps);
  });

  it("transposes the row's note and every step's own note, leaving gaps as gaps", () => {
    const row = { ...synthRow("bass808", [0]), note: 36, stepNotes: [38, null] };
    expect(transposeRow(row, 5)).toEqual({ note: 41, stepNotes: [43, null] });
  });

  it("names notes in scientific pitch", () => {
    expect(noteName(60)).toBe("C4");
    expect(noteName(69)).toBe("A4");
    expect(noteName(61)).toBe("C#4");
  });
});

describe("patterns", () => {
  it("starts with something playable at the session tempo", () => {
    const pattern = defaultPattern(95);
    expect(pattern.bpm).toBe(95);
    expect(pattern.rows.some((row) => row.steps.some(Boolean))).toBe(true);
  });

  it("tells patterns that would render the same apart from ones that wouldn't", () => {
    const a = defaultPattern(90);
    const b = JSON.parse(JSON.stringify(a));
    expect(samePattern(a, b)).toBe(true);
    b.swing = 0.5;
    expect(samePattern(a, b)).toBe(false);
  });
});
