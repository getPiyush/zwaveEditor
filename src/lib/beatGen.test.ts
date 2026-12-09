import { describe, expect, it } from "vitest";

import type { VocalAnalysis } from "../types";
import {
  beatStartInVocal,
  formatShift,
  fullLengthPattern,
  generateBeats,
  keyName,
  MAX_VARIATIONS,
  PREVIEW_PATTERN_BARS,
  previewStartInVocal,
  shiftGrid,
} from "./beatGen";

/** A minute of sung vocal at 90 BPM in A minor, its first line starting on bar 3. */
const vocal: VocalAnalysis = {
  durationSecs: 60,
  bpm: 90,
  tempoConfidence: 0.8,
  downbeatSecs: 0.4,
  keyRoot: 9,
  keyMinor: true,
  keyConfidence: 0.7,
  chords: [
    { root: 9, minor: true },
    { root: 5, minor: false },
    { root: 0, minor: false },
    { root: 7, minor: false },
  ],
  medianNote: 62,
  lowNote: 55,
  highNote: 69,
  voicedRatio: 0.7,
  accents: [1, 0, 0.2, 0, 0.6, 0, 0.3, 0, 0.9, 0, 0.2, 0, 0.6, 0, 0.4, 0],
  onsetsPerBeat: 1.5,
  syncopation: 0.3,
  swing: 0.1,
  loudnessDb: -18,
  phrases: [
    { startSecs: 5.73, endSecs: 10 },
    { startSecs: 12, endSecs: 20 },
  ],
  phraseBars: 2,
  stanzas: 1,
};

const bar = (bpm: number) => 240 / bpm;

describe("generating beats", () => {
  it("offers the number asked for, best fitting first, within the limits", () => {
    const beats = generateBeats(vocal, { count: 3, seed: 1 });
    expect(beats).toHaveLength(3);
    expect(beats.map((b) => b.fit)).toEqual([...beats.map((b) => b.fit)].sort((x, y) => y - x));
    expect(generateBeats(vocal, { count: 99, seed: 1 })).toHaveLength(MAX_VARIATIONS);
    expect(generateBeats(vocal, { count: 0, seed: 1 })).toHaveLength(1);
  });

  it("builds playable preview-length patterns at the vocal's tempo", () => {
    for (const beat of generateBeats(vocal, { count: MAX_VARIATIONS, seed: 4 })) {
      expect(beat.pattern.bpm).toBe(90);
      expect(beat.pattern.bars).toBe(PREVIEW_PATTERN_BARS);
      expect(beat.pattern.rows.length).toBeGreaterThan(0);
      expect(beat.pattern.rows.length).toBeLessThanOrEqual(12);
      expect(beat.pattern.rows.every((row) => row.steps.some(Boolean))).toBe(true);
      expect(beat.instruments.length).toBeGreaterThan(0);
    }
  });

  it("gives the same beats for the same seed, and different ones for another", () => {
    const patterns = (seed: number) => generateBeats(vocal, { count: 3, seed }).map((b) => b.pattern);
    const stripIds = (p: unknown) => JSON.stringify(p).replace(/"row-[^"]+"/g, '"id"');
    expect(stripIds(patterns(7))).toBe(stripIds(patterns(7)));
    expect(stripIds(patterns(7))).not.toBe(stripIds(patterns(8)));
  });

  it("uses a tempo given instead of the detected one, kept in range", () => {
    expect(generateBeats(vocal, { count: 1, seed: 1, bpm: 120 })[0].pattern.bpm).toBe(120);
    expect(generateBeats(vocal, { count: 1, seed: 1, bpm: 999 })[0].pattern.bpm).toBe(220);
  });

  it("copes with a vocal where no chords or pitch were found", () => {
    const bare = { ...vocal, chords: [], lowNote: null, highNote: null, medianNote: null, accents: [] };
    expect(generateBeats(bare, { count: 2, seed: 3 })).toHaveLength(2);
  });

  it("names keys", () => {
    expect(keyName(9, true)).toBe("A minor");
    expect(keyName(-1, false)).toBe("B major");
  });
});

describe("the bar grid under the vocal", () => {
  it("moves the downbeat and the accents together, wrapping within the bar", () => {
    const shifted = shiftGrid(vocal, 4); // one beat later
    expect(shifted.downbeatSecs).toBeCloseTo(0.4 + bar(90) / 4);
    expect(shifted.accents[0]).toBe(vocal.accents[4]);
    expect(shiftGrid(vocal, 0)).toBe(vocal);
    const back = shiftGrid(shiftGrid(vocal, 3), -3);
    expect(back.downbeatSecs).toBeCloseTo(vocal.downbeatSecs);
    expect(back.accents).toEqual(vocal.accents);
  });

  it("describes a shift in beats", () => {
    expect(formatShift(0)).toBe("as detected");
    expect(formatShift(2)).toBe("+½ beat");
    expect(formatShift(-4)).toBe("−1 beat");
    expect(formatShift(5)).toBe("+1¼ beats");
  });

  it("starts the beat on the detected bar line at the detected tempo, half or double", () => {
    expect(beatStartInVocal(vocal, 90)).toBe(0.4);
    expect(beatStartInVocal(vocal, 180)).toBe(0.4);
    expect(beatStartInVocal(vocal, 45)).toBe(0.4);
  });

  it("starts the beat with the first line at any other tempo", () => {
    expect(beatStartInVocal(vocal, 100)).toBe(5.73);
  });

  it("stretches a pattern to run from its start to the end of the vocal", () => {
    const pattern = generateBeats(vocal, { count: 1, seed: 1 })[0].pattern;
    const full = fullLengthPattern(pattern, vocal);
    expect(0.4 + full.bars * bar(90)).toBeGreaterThanOrEqual(60);
    expect(0.4 + (full.bars - 1) * bar(90)).toBeLessThan(60);
  });

  it("previews from the start of the four-bar cycle the first line falls in", () => {
    // Bars are 2.667 s from 0.4, so the line at 5.73 s is in bar 3: the first cycle.
    expect(previewStartInVocal(vocal, 90)).toBeCloseTo(0.4);
    // A line in the second cycle (bar 5 onwards, from 11.07 s) previews from there.
    const later = { ...vocal, phrases: [{ startSecs: 12, endSecs: 20 }] };
    expect(previewStartInVocal(later, 90)).toBeCloseTo(0.4 + 4 * bar(90));
    // A line up to a sixteenth of a bar early is a pickup into the cycle, not the one before.
    const pickup = { ...vocal, phrases: [{ startSecs: 0.4 + 4 * bar(90) - 0.5, endSecs: 20 }] };
    expect(previewStartInVocal(pickup, 90)).toBeCloseTo(0.4 + 4 * bar(90));
  });
});
