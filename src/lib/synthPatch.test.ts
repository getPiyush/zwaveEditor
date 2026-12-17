import { describe, expect, it } from "vitest";

import { noteRange, soundLabel } from "./beat";
import { patchLabel, presetOf, SYNTH_PRESETS } from "./synthPatch";

describe("the synth presets", () => {
  it("each have their own id and are recognised untouched", () => {
    expect(new Set(SYNTH_PRESETS.map((p) => p.id)).size).toBe(SYNTH_PRESETS.length);
    for (const preset of SYNTH_PRESETS) expect(presetOf({ ...preset.patch })).toBe(preset);
  });

  it("become custom once changed", () => {
    const pad = SYNTH_PRESETS.find((p) => p.id === "pad")!;
    expect(patchLabel(pad.patch)).toBe("Pad");
    expect(patchLabel({ ...pad.patch, cutoff: 123 })).toBe("Synth (custom)");
  });

  it("name and range a synth row", () => {
    const sub = SYNTH_PRESETS.find((p) => p.id === "sub")!;
    expect(soundLabel({ kind: "analog", patch: sub.patch })).toBe("Sub bass");
    const row = { id: "r", sound: { kind: "analog" as const, patch: sub.patch }, steps: [], gain: 1, note: 36, choke: true, muted: false };
    expect(noteRange(row)).toEqual(sub.range);
    expect(noteRange({ ...row, sound: { kind: "analog", patch: { ...sub.patch, sub: 0.5 } } })).toEqual([24, 96]);
  });
});
