import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  closeClip: vi.fn(async () => {}),
  setMix: vi.fn(async () => {}),
}));
vi.mock("../lib/api", () => api);

const { useSession, changeTrack } = await import("./session");
const { clearHistory, latestStep } = await import("./history");
const { deleteTrack } = await import("./editing");
const { toast, dismissSource, useToasts } = await import("./toasts");

const clip = (id: number) => ({ id, name: `clip ${id}`, version: 0, durationSecs: 1 }) as never;
const track = (id: number) => ({ clip: clip(id), gain: 1, muted: false, soloed: false, inMaster: true, offset: 0 });
const toasts = () => useToasts.getState().toasts;

beforeEach(() => {
  useToasts.setState({ toasts: [] });
  clearHistory();
  useSession.setState({ tracks: [track(1), track(2)], patterns: [], stems: [], stemTrail: [] });
});

describe("toasts", () => {
  it("deleting a track says so, with Undo tied to that very step", () => {
    deleteTrack(1);
    const [shown] = toasts();
    expect(shown.message).toBe('Deleted "clip 1"');
    expect(shown.action?.label).toBe("Undo");
    expect(shown.action?.entry).toBe(latestStep());

    // Something else done since: the toast's step is no longer the latest, so
    // the button (which checks this) would hide.
    changeTrack(2, { gain: 0.5 });
    expect(shown.action?.entry).not.toBe(latestStep());
  });

  it("keeps one toast per source, and takes it back when asked", () => {
    toast("first", { kind: "error", source: "session" });
    toast("second", { kind: "error", source: "session" });
    expect(toasts().map((t) => t.message)).toEqual(["second"]);
    dismissSource("session");
    expect(toasts()).toEqual([]);
  });

  it("shows at most four, dropping the oldest", () => {
    for (let i = 1; i <= 6; i++) toast(`t${i}`, { kind: "error" });
    expect(toasts().map((t) => t.message)).toEqual(["t3", "t4", "t5", "t6"]);
  });
});
