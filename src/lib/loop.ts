import { barSeconds, floorToBar, snapTime } from "./beat";
import { sections } from "./markers";
import type { BeatSettings, Marker } from "../types";

export interface LoopRegion {
  start: number;
  end: number;
}

/** A loop shorter than this is ignored, by the engine as well. */
export const MIN_LOOP_SECONDS = 0.05;

/**
 * Where a playhead running from `base` for `elapsed` seconds is, going round
 * the loop as the engine does: only if it started inside the loop.
 */
export function loopedPosition(base: number, elapsed: number, loop: LoopRegion | null): number {
  const position = base + elapsed;
  if (!loop || base >= loop.end || base < loop.start - 1e-6 || position < loop.end) return position;
  const length = loop.end - loop.start;
  if (length < MIN_LOOP_SECONDS) return position;
  return loop.start + ((position - loop.start) % length);
}

/** A region from two times in either order, snapped to the beat grid if there is one. */
export function regionBetween(a: number, b: number, beat: BeatSettings | undefined, free: boolean): LoopRegion {
  const snap = (t: number) => (beat && !free ? snapTime(t, beat) : Math.max(0, t));
  const [start, end] = a <= b ? [a, b] : [b, a];
  return { start: snap(start), end: snap(end) };
}

/**
 * A loop around `time`: the section it falls in if there are markers, else
 * its bar in beat mode, else null.
 */
export function loopAround(
  time: number,
  markers: Marker[],
  end: number,
  beat: BeatSettings | undefined,
): LoopRegion | null {
  const section = sections(markers, end).find((s) => time >= s.marker.startSecs && time < s.end);
  if (section && section.end - section.marker.startSecs >= MIN_LOOP_SECONDS) {
    return { start: section.marker.startSecs, end: section.end };
  }
  if (beat) {
    const start = floorToBar(time, beat.bpm);
    return { start, end: start + barSeconds(beat.bpm) };
  }
  return null;
}

/** How long a loop is, as the strip labels it: in bars in beat mode, else in seconds. */
export function loopLength(loop: LoopRegion, beat: BeatSettings | undefined): string {
  const seconds = loop.end - loop.start;
  if (beat) {
    const bars = seconds / barSeconds(beat.bpm);
    const rounded = Math.round(bars * 4) / 4;
    if (Math.abs(bars - rounded) < 1e-3) return `${rounded} bar${rounded === 1 ? "" : "s"}`;
  }
  return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`;
}
