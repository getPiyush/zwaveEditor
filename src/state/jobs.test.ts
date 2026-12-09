import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  cancelJob: vi.fn(async () => {}),
  onJobProgress: vi.fn(() => () => {}),
  closeClip: vi.fn(async () => {}),
  setMix: vi.fn(async () => {}),
  importAudio: vi.fn(),
  insertAudioFile: vi.fn(),
  isSupportedFile: vi.fn(() => true),
}));
vi.mock("../lib/api", () => api);

const { runJob, cancelJob, isCancelled, useJobs } = await import("./jobs");
const { insertFile, openPaths, useSession } = await import("./session");

const jobs = () => useJobs.getState().jobs;

beforeEach(() => {
  vi.useFakeTimers();
  useJobs.setState({ jobs: [] });
  useSession.setState({ tracks: [], error: null });
});
afterEach(() => vi.useRealTimers());

describe("jobs", () => {
  it("shows a job only once it has run a moment, and drops it when it ends", async () => {
    let finish!: (v: string) => void;
    const running = runJob("Importing a.wav", () => new Promise<string>((resolve) => (finish = resolve)));
    expect(jobs()).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(jobs().map((j) => j.label)).toEqual(["Importing a.wav"]);
    finish("done");
    expect(await running).toBe("done");
    expect(jobs()).toEqual([]);
  });

  it("never shows a quick job", async () => {
    await runJob("Quick", async () => 1);
    vi.advanceTimersByTime(1000);
    expect(jobs()).toEqual([]);
  });

  it("passes cancel to the backend and marks the job as cancelling", async () => {
    let fail!: (e: unknown) => void;
    const running = runJob("Exporting", (job) => {
      expect(job).toBeGreaterThan(0);
      return new Promise((_, reject) => (fail = reject));
    });
    vi.advanceTimersByTime(300);
    const [job] = jobs();
    cancelJob(job.id);
    expect(api.cancelJob).toHaveBeenCalledWith(job.id);
    expect(jobs()[0].cancelling).toBe(true);
    fail("cancelled");
    await expect(running).rejects.toBe("cancelled");
    expect(isCancelled("cancelled")).toBe(true);
    expect(isCancelled(new Error("disk full"))).toBe(false);
  });

  it("cancelling one import stops the batch, keeps what came in, and reports no error", async () => {
    const clip = (id: number) => ({ id, name: `${id}.wav`, version: 0, durationSecs: 1 });
    api.importAudio
      .mockResolvedValueOnce(clip(1))
      .mockRejectedValueOnce("cancelled")
      .mockResolvedValueOnce(clip(3));
    await openPaths(["/a/1.wav", "/a/2.wav", "/a/3.wav"]);
    expect(useSession.getState().tracks.map((t) => t.clip.id)).toEqual([1]);
    expect(api.importAudio).toHaveBeenCalledTimes(2);
    expect(useSession.getState().error).toBeNull();
  });

  it("reports a real failure, but not a cancellation", async () => {
    api.insertAudioFile.mockRejectedValueOnce("disk full");
    expect(await insertFile(1, "/a/b.wav", true)).toBe(false);
    expect(useSession.getState().error).toBe("disk full");

    useSession.setState({ error: null });
    api.insertAudioFile.mockRejectedValueOnce("cancelled");
    expect(await insertFile(1, "/a/b.wav", true)).toBe(false);
    expect(useSession.getState().error).toBeNull();
  });
});

describe("command errors", () => {
  it("tells a cancel from a failure by its kind, as Rust sends it", async () => {
    const { CommandError, errorKind } = await import("../lib/errors");
    const cancelled = new CommandError("cancelled", "cancelled");
    const missing = new CommandError("fileMissing", "file not found: /a.wav");
    expect(isCancelled(cancelled)).toBe(true);
    expect(isCancelled(missing)).toBe(false);
    expect(errorKind(missing)).toBe("fileMissing");
    expect(missing.message).toBe("file not found: /a.wav");
    expect(missing).toBeInstanceOf(Error);
    expect(errorKind(new Error("plain"))).toBeNull();
  });
});
