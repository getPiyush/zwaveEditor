import { describe, expect, it } from "vitest";

import {
  arpSequence,
  buildRows,
  chordIntervals,
  chordLabel,
  parseChord,
  parseProgression,
  voiceLead,
  withSevenths,
  type ChordToolSettings,
} from "./chords";

const C_MAJOR = { root: 0, minor: false };
const A_MINOR = { root: 9, minor: true };

const labels = (text: string, key = C_MAJOR) => parseProgression(text, key)?.map(chordLabel);

describe("parseProgression", () => {
  it("reads numerals in a major key", () => {
    expect(labels("I V vi IV")).toEqual(["C", "G", "Am", "F"]);
  });

  it("reads numerals against the natural minor scale", () => {
    expect(labels("i VI III VII", A_MINOR)).toEqual(["Am", "F", "C", "G"]);
    expect(labels("i iv VI V", A_MINOR)).toEqual(["Am", "Dm", "F", "E"]);
  });

  it("reads chord names, sevenths and borrowed chords", () => {
    expect(labels("Am7, F#m - Cmaj7 | Bb")).toEqual(["Am7", "F#m", "Cmaj7", "A#"]);
    expect(labels("bVII V7 iidim Isus4")).toEqual(["A#", "G7", "Ddim", "Csus4"]);
  });

  it("refuses what it can't read", () => {
    expect(parseProgression("I V banana", C_MAJOR)).toBeNull();
    expect(parseProgression("   ", C_MAJOR)).toBeNull();
    expect(parseChord("Iv", C_MAJOR)).toBeNull();
  });
});

describe("withSevenths", () => {
  it("adds the key's own seventh", () => {
    const chords = withSevenths(parseProgression("I ii V", C_MAJOR)!, C_MAJOR);
    expect(chords.map(chordLabel)).toEqual(["Cmaj7", "Dm7", "G7"]);
    expect(chordIntervals(chords[0])).toEqual([0, 4, 7, 11]);
  });
});

describe("voiceLead", () => {
  it("keeps each chord close to the one before", () => {
    const voiced = voiceLead(parseProgression("I V vi IV", C_MAJOR)!, 60);
    for (let i = 1; i < voiced.length; i++) {
      const moved = voiced[i].reduce((sum, n, v) => sum + Math.abs(n - voiced[i - 1][v]), 0);
      expect(moved).toBeLessThanOrEqual(6);
    }
    // Every chord still has the right notes.
    expect(voiced[1].map((n) => n % 12).sort((a, b) => a - b)).toEqual([2, 7, 11]);
    voiced.flat().forEach((n) => expect(Math.abs(n - 60)).toBeLessThanOrEqual(12));
  });
});

describe("arpSequence", () => {
  it("walks the chord in each pattern", () => {
    expect(arpSequence([60, 64, 67], "up", 1)).toEqual([60, 64, 67]);
    expect(arpSequence([60, 64, 67], "down", 1)).toEqual([67, 64, 60]);
    expect(arpSequence([60, 64, 67], "upDown", 2)).toEqual([60, 64, 67, 72, 76, 79, 76, 72, 67, 64]);
    expect(arpSequence([60, 64, 67], "pinky", 1)).toEqual([60, 64, 60, 67]);
  });

  it("plays only chord notes when random, without repeating one", () => {
    const seq = arpSequence([60, 64, 67], "random", 1, 3);
    seq.forEach((n, i) => {
      expect([60, 64, 67]).toContain(n);
      if (i > 0) expect(n).not.toBe(seq[i - 1]);
    });
    expect(arpSequence([60, 64, 67], "random", 1, 3)).toEqual(seq);
  });
});

const base: ChordToolSettings = {
  chords: parseProgression("I V vi IV", C_MAJOR)!,
  stepsPerChord: 16,
  sound: "piano",
  mode: "chords",
  rhythm: "hold",
  arpPattern: "up",
  arpRate: 1,
  arpOctaves: 1,
  bass: null,
};

describe("buildRows", () => {
  it("stacks a row per chord tone, a chord a bar", () => {
    const { rows, bars } = buildRows(base);
    expect(bars).toBe(4);
    expect(rows).toHaveLength(3);
    rows.forEach((row) => {
      expect(row.steps).toHaveLength(64);
      expect(row.steps.flatMap((on, i) => (on ? [i] : []))).toEqual([0, 16, 32, 48]);
    });
    const chordAt = (s: number) => rows.map((row) => row.stepNotes![s]! % 12).sort((a, b) => a - b);
    expect(chordAt(0)).toEqual([0, 4, 7]);
    expect(chordAt(16)).toEqual([2, 7, 11]);
    expect(chordAt(32)).toEqual([0, 4, 9]);
  });

  it("plays house stabs off the beat, two chords a bar", () => {
    const { rows, bars } = buildRows({ ...base, rhythm: "offbeat", stepsPerChord: 8 });
    expect(bars).toBe(2);
    expect(rows[0].steps.flatMap((on, i) => (on ? [i] : []))).toEqual([2, 6, 10, 14, 18, 22, 26, 30]);
  });

  it("holds a synth pad for exactly its chord", () => {
    const { rows } = buildRows({ ...base, sound: "analog:pad", stepsPerChord: 32 });
    expect(rows[0].sound.kind === "analog" && rows[0].sound.patch.length).toBe(32);
    expect(rows[0].steps).toHaveLength(128);
  });

  it("arpeggiates into one row and adds a bass on the roots", () => {
    const { rows } = buildRows({ ...base, mode: "arp", arpRate: 2, sound: "analog:pluck", bass: "analog:sub" });
    expect(rows).toHaveLength(2);
    const [arp, bass] = rows;
    expect(arp.steps.filter(Boolean)).toHaveLength(32);
    // Each bar's notes come from its chord.
    for (let s = 16; s < 32; s += 2) expect([2, 7, 11]).toContain(arp.stepNotes![s]! % 12);
    expect(bass.steps.flatMap((on, i) => (on ? [i] : []))).toEqual([0, 16, 32, 48]);
    expect(bass.stepNotes!.filter((n) => n !== null).map((n) => n! % 12)).toEqual([0, 7, 9, 5]);
    bass.stepNotes!.forEach((n) => n !== null && expect(n).toBeLessThanOrEqual(55));
  });
});
