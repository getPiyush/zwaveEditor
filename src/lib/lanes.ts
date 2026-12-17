import type { Track } from "../types";

/** One timeline row: the tracks drawn on it, in the order they come in the session. */
export interface Lane {
  /** Indices into the track list, in list order. */
  members: number[];
}

/** Copies may touch end to start; anything more is an overlap. */
const TOUCH = 1e-6;

/**
 * Lays tracks out in rows. Outside beat mode every track has its own row. In
 * beat mode the copies of one pattern share a row while they don't overlap in
 * time; copies layered on top of each other spill onto a second row, and so
 * on. Each row sits where its first track is in the list.
 *
 * `keep` is the layout to hold on to while something is being dragged, so a
 * beat doesn't jump rows under the pointer; it is used if it still covers
 * exactly these tracks.
 */
export function packLanes(tracks: Track[], beatMode: boolean, keep?: number[][] | null): Lane[] {
  if (!beatMode) return tracks.map((_, index) => ({ members: [index] }));

  if (keep) {
    const indexOf = new Map(tracks.map((track, index) => [track.clip.id, index]));
    const ids = keep.flat();
    if (ids.length === tracks.length && ids.every((id) => indexOf.has(id)) && new Set(ids).size === ids.length) {
      return keep.map((row) => ({ members: row.map((id) => indexOf.get(id)!).sort((a, b) => a - b) }));
    }
  }

  // Rows in the order they open; a row opens at its first track's place in the list.
  const rows: { pattern: string | null; members: number[]; ends: { start: number; end: number }[] }[] = [];
  const open = new Map<string, typeof rows>();
  tracks.forEach((track, index) => {
    const pattern = track.patternId ?? null;
    if (pattern === null) {
      rows.push({ pattern, members: [index], ends: [] });
      return;
    }
    const span = { start: track.offset, end: track.offset + track.clip.durationSecs };
    const family = open.get(pattern) ?? [];
    const fits = family.find((row) =>
      row.ends.every((other) => span.end <= other.start + TOUCH || span.start >= other.end - TOUCH),
    );
    if (fits) {
      fits.members.push(index);
      fits.ends.push(span);
      return;
    }
    const row = { pattern, members: [index], ends: [span] };
    rows.push(row);
    family.push(row);
    open.set(pattern, family);
  });
  return rows.map(({ members }) => ({ members }));
}

/** The layout as clip ids, to hand back to packLanes as `keep`. */
export function laneIds(lanes: Lane[], tracks: Track[]): number[][] {
  return lanes.map((lane) => lane.members.map((index) => tracks[index].clip.id));
}

/**
 * The track a row's header speaks for: the active one if it is on the row,
 * else the earliest on the timeline.
 */
export function laneFocus(lane: Lane, tracks: Track[], activeClipId: number | null): number {
  const active = lane.members.find((index) => tracks[index].clip.id === activeClipId);
  if (active !== undefined) return active;
  return lane.members.reduce((best, index) => (tracks[index].offset < tracks[best].offset ? index : best));
}

/**
 * The copy on a row under a time on the timeline: the one playing then, else
 * the nearest.
 */
export function memberAt(lane: Lane, tracks: Track[], seconds: number): number {
  let best = lane.members[0];
  let bestDistance = Infinity;
  for (const index of lane.members) {
    const { offset, clip } = tracks[index];
    const distance = seconds < offset ? offset - seconds : seconds > offset + clip.durationSecs ? seconds - offset - clip.durationSecs : 0;
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  }
  return best;
}

/** Moves a whole row to before row `slot`; returns the new order of the tracks, as clip ids. */
export function moveLane(lanes: Lane[], tracks: Track[], from: number, slot: number): number[] {
  const to = slot > from ? slot - 1 : slot;
  const order = lanes.map((lane) => lane.members);
  if (from >= 0 && from < order.length && to !== from) {
    const [row] = order.splice(from, 1);
    order.splice(to, 0, row);
  }
  return order.flat().map((index) => tracks[index].clip.id);
}

/** Settings a row's header changes on every copy on it. */
export const SHARED_SETTINGS = ["gain", "muted", "soloed", "inMaster", "fx"] as const;
