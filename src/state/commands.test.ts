import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ closeClip: vi.fn(async () => {}), setMix: vi.fn(async () => {}) }));

const { COMMANDS, runCommand } = await import("./commands");
const { useView } = await import("./view");
const { useSession } = await import("./session");

const clip = { id: 1, name: "a", version: 0, durationSecs: 10 } as never;

beforeEach(() => {
  useSession.setState({ tracks: [{ clip, gain: 1, muted: false, soloed: false, inMaster: true, offset: 0 }] });
  useView.setState({ view: { start: 0, end: 10 } });
});

const span = () => useView.getState().view.end - useView.getState().view.start;

describe("running commands", () => {
  it("runs once when one key press arrives both as a menu shortcut and as a key event", () => {
    runCommand("zoom-in", "keys");
    runCommand("zoom-in", "menu");
    expect(span()).toBe(5);
  });

  it("runs every time when the same route repeats it, as a held key does", () => {
    useView.setState({ view: { start: 0, end: 2 } });
    runCommand("zoom-out", "keys");
    runCommand("zoom-out", "keys");
    expect(span()).toBe(8); // 2 → 4 → 8
  });

  it("greys out what doesn't apply", () => {
    expect(COMMANDS.delete.enabled()).toBe(false);
    expect(COMMANDS.undo.label()).toBe("Undo");
    expect(COMMANDS.fit.enabled()).toBe(true);
  });
});
