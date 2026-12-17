import { describe, expect, it } from "vitest";

import type { Track } from "../types";
import { laneFocus, laneIds, memberAt, moveLane, packLanes } from "./lanes";

const track = (id: number, offset: number, length: number, patternId?: string): Track =>
  ({
    clip: { id, name: `t${id}`, durationSecs: length } as Track["clip"],
    gain: 1,
    muted: false,
    soloed: false,
    inMaster: true,
    offset,
    patternId,
  }) as Track;

const rows = (tracks: Track[], beatMode = true) => laneIds(packLanes(tracks, beatMode), tracks);

describe("packLanes", () => {
  it("gives every track its own row outside beat mode", () => {
    const tracks = [track(1, 0, 2, "a"), track(2, 4, 2, "a")];
    expect(rows(tracks, false)).toEqual([[1], [2]]);
  });

  it("puts copies of a beat that follow each other on one row", () => {
    const tracks = [track(1, 0, 2, "a"), track(2, 2, 2, "a"), track(3, 6, 2, "a")];
    expect(rows(tracks)).toEqual([[1, 2, 3]]);
  });

  it("moves copies layered on top of each other to another row", () => {
    const tracks = [track(1, 0, 4, "a"), track(2, 2, 4, "a"), track(3, 4, 2, "a")];
    expect(rows(tracks)).toEqual([[1, 3], [2]]);
  });

  it("keeps different beats and audio tracks apart, each row where its first track is", () => {
    const tracks = [track(1, 0, 2, "a"), track(9, 0, 10), track(2, 0, 2, "b"), track(3, 4, 2, "a"), track(4, 4, 2, "b")];
    expect(rows(tracks)).toEqual([[1, 3], [9], [2, 4]]);
  });

  it("holds a layout while it still covers the same tracks", () => {
    const tracks = [track(1, 0, 2, "a"), track(2, 1, 2, "a")];
    expect(laneIds(packLanes(tracks, true, [[1, 2]]), tracks)).toEqual([[1, 2]]);
    // A track gone or added: the kept layout no longer fits, so it repacks.
    expect(laneIds(packLanes(tracks, true, [[1]]), tracks)).toEqual([[1], [2]]);
  });
});

describe("rows of copies", () => {
  const tracks = [track(1, 4, 2, "a"), track(2, 0, 2, "a"), track(3, 8, 2, "a"), track(7, 0, 1)];
  const [lane, audio] = packLanes(tracks, true);

  it("speak for the active copy, else the earliest", () => {
    expect(tracks[laneFocus(lane, tracks, 3)].clip.id).toBe(3);
    expect(tracks[laneFocus(lane, tracks, null)].clip.id).toBe(2);
  });

  it("find the copy under a time, or the nearest one", () => {
    expect(tracks[memberAt(lane, tracks, 5)].clip.id).toBe(1);
    expect(tracks[memberAt(lane, tracks, 2.5)].clip.id).toBe(2);
    expect(tracks[memberAt(lane, tracks, 7.5)].clip.id).toBe(3);
  });

  it("move as a block when a row is dragged", () => {
    expect(moveLane([lane, audio], tracks, 1, 0)).toEqual([7, 1, 2, 3]);
    expect(moveLane([lane, audio], tracks, 0, 0)).toEqual([1, 2, 3, 7]);
  });
});
