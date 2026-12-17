import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ClipInfo, Track } from "../types";

// The backend, as far as the session and its history use it. Each clip keeps
// a version number, bumped on every edit, undo and redo, as Rust does.
const versions = new Map<number, number>();
const bump = (id: number): ClipInfo => {
  const version = (versions.get(id) ?? 0) + 1;
  versions.set(id, version);
  return clip(id, version);
};
const api = vi.hoisted(() => ({
  closeClip: vi.fn(async (_id: number) => {}),
  deleteRange: vi.fn(),
  undoEdit: vi.fn(),
  redoEdit: vi.fn(),
  renameClip: vi.fn(),
  renderMix: vi.fn(),
  setMix: vi.fn(async () => {}),
  transportPause: vi.fn(async () => {}),
  transportSeek: vi.fn(async () => {}),
  transportState: vi.fn(async () => ({ positionSecs: 0 })),
}));
vi.mock("../lib/api", () => api);

const { useSession, changeTrack, changeTracks, moveTracks, orderTracks, removeTrack, editSelection, renameTrack, openStem, leaveStems, closeAll } =
  await import("./session");
const { useHistory, undo, redo, collectClips, clearHistory } = await import("./history");

function clip(id: number, version = 0, name = `clip ${id}`): ClipInfo {
  return {
    id,
    name,
    path: "",
    sampleRate: 48000,
    channelCount: 2,
    frameCount: 48000,
    durationSecs: 1,
    codec: "wav",
    bitsPerSample: 16,
    fileSizeBytes: 0,
    version,
    canUndo: version > 0,
    canRedo: false,
  } as ClipInfo;
}

function track(id: number, extra: Partial<Track> = {}): Track {
  return { clip: clip(id), gain: 1, muted: false, soloed: false, inMaster: true, offset: 0, ...extra };
}

const tracks = () => useSession.getState().tracks;
const labels = () => useHistory.getState().undo.map((e) => e.label);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  versions.clear();
  clearHistory();
  useSession.setState({ tracks: [track(1), track(2)], patterns: [], stems: [], stemTrail: [], error: null });
  api.deleteRange.mockImplementation(async (id: number) => bump(id));
  api.undoEdit.mockImplementation(async (id: number) => bump(id));
  api.redoEdit.mockImplementation(async (id: number) => bump(id));
  api.renameClip.mockImplementation(async (id: number, name: string) => clip(id, versions.get(id) ?? 0, name));
});

describe("session-wide undo", () => {
  it("undoes and redoes track settings, merging a slider drag into one step", async () => {
    changeTrack(1, { gain: 0.8 });
    changeTrack(1, { gain: 0.5 });
    changeTrack(2, { muted: true });
    expect(labels()).toEqual(["Volume", "Mute"]);

    await undo();
    expect(tracks()[1].muted).toBe(false);
    await undo();
    expect(tracks()[0].gain).toBe(1);
    expect(await undo()).toBeNull();

    await redo();
    expect(tracks()[0].gain).toBe(0.5);
    await redo();
    expect(tracks()[1].muted).toBe(true);
  });

  it("changes every copy on a beat's row in one step, and reorders by id", async () => {
    useSession.setState({ tracks: [track(1), track(2), track(3)] });
    changeTracks([1, 3], { muted: true });
    changeTracks([1, 3], { gain: 0.6 });
    changeTracks([1, 3], { gain: 0.4 });
    expect(tracks().map((t) => [t.muted, t.gain])).toEqual([
      [true, 0.4],
      [false, 1],
      [true, 0.4],
    ]);
    expect(labels()).toEqual(["Mute", "Volume"]);

    orderTracks([3, 1]);
    expect(tracks().map((t) => t.clip.id)).toEqual([3, 1, 2]);
    await undo();
    expect(tracks().map((t) => t.clip.id)).toEqual([1, 2, 3]);
  });

  it("leaves no step for a drag that ends back where it began", () => {
    moveTracks(new Map([[1, 4]]));
    moveTracks(new Map([[1, 0]]));
    expect(labels()).toEqual([]);
  });

  it("undoes audio edits in Rust, in order across tracks", async () => {
    await editSelection("delete", { clipId: 1, start: 0, end: 0.5 });
    await editSelection("delete", { clipId: 2, start: 0, end: 0.5 });
    expect(labels()).toEqual(["Delete", "Delete"]);

    await undo();
    expect(api.undoEdit).toHaveBeenLastCalledWith(2);
    await undo();
    expect(api.undoEdit).toHaveBeenLastCalledWith(1);
    // The track shows the clip as Rust now has it.
    expect(tracks()[0].clip.version).toBe(versions.get(1));

    await redo();
    expect(api.redoEdit).toHaveBeenLastCalledWith(1);
  });

  it("a new change drops what was undone", async () => {
    changeTrack(1, { gain: 0.5 });
    await undo();
    changeTrack(2, { soloed: true });
    expect(useHistory.getState().redo).toEqual([]);
    expect(await redo()).toBeNull();
  });

  it("undoes a rename through Rust", async () => {
    await renameTrack(1, "Vocals");
    expect(tracks()[0].clip.name).toBe("Vocals");
    await undo();
    expect(api.renameClip).toHaveBeenLastCalledWith(1, "clip 1");
    expect(tracks()[0].clip.name).toBe("clip 1");
  });

  it("brings a deleted track back, and only closes its clip once undo can't", async () => {
    const stop = collectClips();
    await flush();
    removeTrack(1);
    await flush();
    expect(api.closeClip).not.toHaveBeenCalled();

    await undo();
    expect(tracks().map((t) => t.clip.id)).toEqual([1, 2]);

    await redo();
    await flush();
    expect(api.closeClip).not.toHaveBeenCalled();

    clearHistory();
    await flush();
    expect(api.closeClip).toHaveBeenCalledWith(1);
    expect(api.closeClip).not.toHaveBeenCalledWith(2);
    stop();
  });

  it("closing everything is one step that undo reverses, project name included", async () => {
    const stop = collectClips();
    await flush();
    useSession.setState({ projectName: "Song" });
    changeTrack(1, { gain: 0.5 });
    closeAll();
    await flush();
    expect(tracks()).toEqual([]);
    expect(useSession.getState().projectName).toBeNull();
    expect(api.closeClip).not.toHaveBeenCalled();

    await undo();
    expect(tracks().map((t) => t.clip.id)).toEqual([1, 2]);
    expect(tracks()[0].gain).toBe(0.5);
    expect(useSession.getState().projectName).toBe("Song");

    // Once nothing can bring them back, the clips close.
    await redo();
    clearHistory();
    await flush();
    expect(api.closeClip.mock.calls.map(([id]) => id).sort()).toEqual([1, 2]);
    stop();
  });

  it("leaves the project name alone when undoing an ordinary edit", async () => {
    changeTrack(1, { gain: 0.5 });
    useSession.setState({ projectName: "Saved as later" });
    await undo();
    expect(useSession.getState().projectName).toBe("Saved as later");
  });

  it("stops at an edit Rust can no longer undo, and says so", async () => {
    await editSelection("delete", { clipId: 1, start: 0, end: 0.5 });
    changeTrack(2, { gain: 0.5 });
    await undo();
    api.undoEdit.mockRejectedValueOnce("there is nothing to undo");
    await expect(undo()).rejects.toThrow(/Could not undo delete/);
    expect(useHistory.getState().undo).toEqual([]);
  });
});

describe("stems", () => {
  beforeEach(() => {
    useSession.setState({
      tracks: [track(10, { stemId: "s1" })],
      // A stem is named after its track, as `makeStem` does.
      stems: [{ id: "s1", name: "clip 10", tracks: [track(1), track(2)] }],
    });
    api.renderMix.mockImplementation(async () => clip(11));
  });

  it("keeps undo inside a stem to the stem's own edits", async () => {
    changeTrack(10, { gain: 0.5 });
    await openStem(10);
    expect(tracks().map((t) => t.clip.id)).toEqual([1, 2]);
    expect(labels()).toEqual([]);

    changeTrack(1, { muted: true });
    await undo();
    expect(tracks()[0].muted).toBe(false);
  });

  it("turns everything done inside a stem into one step outside it", async () => {
    await openStem(10);
    await editSelection("delete", { clipId: 1, start: 0, end: 0.5 });
    changeTrack(2, { gain: 0.25 });
    await leaveStems(0);

    expect(tracks().map((t) => t.clip.id)).toEqual([11]);
    expect(labels()).toEqual(["Edit stem"]);

    await undo();
    // The stem's old mixdown is back, its tracks as they were, and the audio
    // edit made inside is undone in Rust too.
    expect(tracks().map((t) => t.clip.id)).toEqual([10]);
    expect(useSession.getState().stems[0].tracks[1].gain).toBe(1);
    expect(api.undoEdit).toHaveBeenCalledWith(1);

    await redo();
    expect(tracks().map((t) => t.clip.id)).toEqual([11]);
    expect(api.redoEdit).toHaveBeenCalledWith(1);
  });

  it("leaves no step behind for a stem opened and left unchanged", async () => {
    await openStem(10);
    await leaveStems(0);
    expect(labels()).toEqual([]);
  });
});
