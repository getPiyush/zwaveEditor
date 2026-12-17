import type { Pattern, PatternRow } from "../types";
import { BEATS_PER_BAR, newRowId } from "./beat";

/** The most slices a chopped loop may have; the renderer refuses more. */
export const MAX_SLICES = 64;

/** The most bars a chop row runs before it loops. */
const MAX_CHOP_BARS = 8;

/** How long a selection might be, in beats: what tempo fitting and slicing assume. */
export const LOOP_LENGTHS: { beats: number; label: string }[] = [
  { beats: 1, label: "1 beat" },
  { beats: 2, label: "2 beats" },
  { beats: 4, label: "1 bar" },
  { beats: 8, label: "2 bars" },
  { beats: 16, label: "4 bars" },
  { beats: 32, label: "8 bars" },
];

/** The tempo a stretch of `seconds` plays at if it is `beats` long. */
export function impliedBpm(seconds: number, beats: number): number {
  return seconds > 0 ? (beats * 60) / seconds : 0;
}

/**
 * The likeliest length of a loop, in beats: the one whose tempo is nearest
 * the session's (by ratio, so 90 against 120 is as near as 160).
 */
export function guessBeats(seconds: number, bpm: number): number {
  let best = LOOP_LENGTHS[0].beats;
  let bestDistance = Infinity;
  for (const { beats } of LOOP_LENGTHS) {
    const distance = Math.abs(Math.log2(impliedBpm(seconds, beats) / bpm));
    if (distance < bestDistance) {
      best = beats;
      bestDistance = distance;
    }
  }
  return best;
}

/** How much to stretch a loop `beats` long to play at `bpm`. */
export function fitFactor(seconds: number, beats: number, bpm: number): number {
  return seconds > 0 ? (beats * 60) / bpm / seconds : 1;
}

export type SliceMode = "hits" | "sixteenth" | "eighth" | "beat";

export const SLICE_MODES: { id: SliceMode; label: string; perBeat: number }[] = [
  { id: "hits", label: "At each hit", perBeat: 0 },
  { id: "sixteenth", label: "Every 1/16", perBeat: 4 },
  { id: "eighth", label: "Every 1/8", perBeat: 2 },
  { id: "beat", label: "Every beat", perBeat: 1 },
];

/** Even slices: `perBeat` to each of the loop's `beats`, in seconds, at most `MAX_SLICES`. */
export function gridSlices(seconds: number, beats: number, perBeat: number): number[] {
  const count = Math.min(MAX_SLICES, Math.max(1, Math.round(beats * perBeat)));
  return Array.from({ length: count }, (_, i) => (i * seconds) / count);
}

/** Slice starts in order, without repeats, at most `MAX_SLICES`, starting at 0. */
export function cleanSlices(starts: number[], seconds: number): number[] {
  const sorted = [...new Set(starts.filter((s) => Number.isFinite(s) && s >= 0 && s < seconds))].sort((a, b) => a - b);
  if (sorted[0] !== 0) sorted.unshift(0);
  return sorted.slice(0, MAX_SLICES);
}

export interface ChopSource {
  /** The loop saved as a sample, and its name. */
  path: string;
  name: string;
  /** How long the loop is, in seconds and in beats. */
  seconds: number;
  beats: number;
  /** Where each slice starts, in seconds. */
  slices: number[];
}

/**
 * A pattern row that plays a loop back slice by slice: each slice on the
 * sixteenth nearest where it falls, its step set to that slice. At the
 * session's tempo it is the loop fitted to the tempo; rearranging the steps
 * makes a new groove from its pieces. A loop shorter than a bar repeats to
 * fill it. Slices cut each other off, as on a sampler.
 */
export function chopRow(source: ChopSource): { row: PatternRow; bars: number } {
  const beats = Math.min(source.beats, MAX_CHOP_BARS * BEATS_PER_BAR);
  const bars = Math.max(1, Math.ceil(beats / BEATS_PER_BAR));
  const length = bars * BEATS_PER_BAR * 4;
  const loopSteps = beats * 4;
  const steps = Array<boolean>(length).fill(false);
  const stepNotes = Array<number | null>(length).fill(null);
  for (let from = 0; from + loopSteps <= length; from += loopSteps) {
    source.slices.forEach((start, index) => {
      // Placed by beat, so a loop cut short at eight bars keeps its timing.
      const at = from + Math.round((start / source.seconds) * source.beats * 4);
      if (at >= from + loopSteps || steps[at]) return;
      steps[at] = true;
      stepNotes[at] = index;
    });
  }
  return {
    bars,
    row: {
      id: newRowId(),
      sound: { kind: "sample", path: source.path, name: source.name, slices: source.slices },
      steps,
      stepNotes,
      gain: 1,
      note: 0,
      choke: true,
      muted: false,
    },
  };
}

/** A new pattern of just the chop row, at `bpm`. */
export function chopPattern(source: ChopSource, bpm: number): Pattern {
  const { row, bars } = chopRow(source);
  return { bpm, bars, swing: 0, rows: [row] };
}
