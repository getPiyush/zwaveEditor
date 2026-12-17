import { BEATS_PER_BAR, beatSeconds, snapTime } from "./beat";
import type { BeatSettings } from "../types";

/** Where another track sits on the timeline, in session seconds. */
export interface Span {
  start: number;
  end: number;
}

export interface SnappedMove {
  /** Where the dragged track should start. */
  offset: number;
  /** What it snapped to: another track's edge, a grid line, or nothing. */
  snappedTo: "edge" | "grid" | null;
}

/**
 * Where a track being dragged should land. Its start or end is pulled onto the
 * start or end of another track when within `magnet` seconds of one, so beats
 * can sit back to back; otherwise its start snaps to the beat grid. `free`
 * (a held Shift) places it exactly where it was dropped.
 */
export function snapMove(
  raw: number,
  length: number,
  others: Span[],
  settings: BeatSettings,
  magnet: number,
  free = false,
): SnappedMove {
  const wanted = Math.max(0, raw);
  if (free) return { offset: wanted, snappedTo: null };

  let best: number | null = null;
  let bestDistance = magnet;
  for (const other of others) {
    for (const edge of [other.start, other.end]) {
      // Our start on their edge, or our end on it.
      for (const candidate of [edge, edge - length]) {
        const distance = Math.abs(candidate - wanted);
        if (candidate >= 0 && distance <= bestDistance) {
          best = candidate;
          bestDistance = distance;
        }
      }
    }
  }
  if (best !== null) return { offset: best, snappedTo: "edge" };

  const gridded = snapTime(wanted, settings);
  return { offset: gridded, snappedTo: gridded === wanted && settings.snap === "off" ? null : "grid" };
}

/**
 * The silence between a track starting at `start` and the nearest track that
 * ends at or before it, or null if none does.
 */
export function gapBefore(start: number, others: Span[]): number | null {
  let nearest: number | null = null;
  for (const other of others) {
    if (other.end <= start + 1e-6 && (nearest === null || other.end > nearest)) nearest = other.end;
  }
  return nearest === null ? null : Math.max(0, start - nearest);
}

/** A gap in bars and beats, such as "2 bars 1 beat", or "no gap". */
export function formatGap(seconds: number, bpm: number): string {
  const beats = Math.round((seconds / beatSeconds(bpm)) * 100) / 100;
  if (beats < 0.01) return "no gap";
  const bars = Math.floor(beats / BEATS_PER_BAR + 1e-6);
  const rest = Math.round((beats - bars * BEATS_PER_BAR) * 100) / 100;
  const parts: string[] = [];
  if (bars > 0) parts.push(`${bars} bar${bars === 1 ? "" : "s"}`);
  if (rest > 0) parts.push(`${rest} beat${rest === 1 ? "" : "s"}`);
  return parts.join(" ");
}
