import type { SynthPatch, SynthWave } from "../types";

/** A starting sound for the EDM synth, with the row settings that suit it. */
export interface SynthPreset {
  id: string;
  label: string;
  patch: SynthPatch;
  /** Default MIDI note for a new row. */
  note: number;
  gain: number;
  /** Mono sounds (basses) cut each note off at the next; pads and chords overlap. */
  choke: boolean;
  range: [number, number];
}

const BASE: SynthPatch = {
  wave: "saw",
  voices: 1,
  detune: 0,
  width: 0.5,
  sub: 0,
  attack: 0.005,
  decay: 0.3,
  sustain: 0.7,
  release: 0.3,
  length: 2,
  cutoff: 18000,
  resonance: 0,
  envAmount: 0,
  glide: 0.08,
};

const preset = (
  id: string,
  label: string,
  changes: Partial<SynthPatch>,
  row: { note: number; gain: number; choke?: boolean; range: [number, number] },
): SynthPreset => ({ id, label, patch: { ...BASE, ...changes }, choke: false, ...row });

/** The synth's starting sounds, as offered in a pattern row's sound menu. */
export const SYNTH_PRESETS: SynthPreset[] = [
  preset(
    "supersaw",
    "Supersaw lead",
    { voices: 7, detune: 0.55, width: 1, attack: 0.01, decay: 0.3, sustain: 0.8, release: 0.35, cutoff: 9000, resonance: 0.1, envAmount: 0.2 },
    { note: 72, gain: 0.35, range: [48, 96] },
  ),
  preset(
    "pluck",
    "Pluck",
    { voices: 3, detune: 0.25, width: 0.6, attack: 0.002, decay: 0.18, sustain: 0, release: 0.15, length: 1, cutoff: 600, resonance: 0.35, envAmount: 0.75 },
    { note: 72, gain: 0.45, range: [48, 96] },
  ),
  preset(
    "pad",
    "Pad",
    { voices: 5, detune: 0.45, width: 1, attack: 0.6, decay: 0.5, sustain: 0.85, release: 1.2, length: 16, cutoff: 2500, resonance: 0.1, envAmount: 0.15 },
    { note: 60, gain: 0.3, range: [36, 84] },
  ),
  preset(
    "stab",
    "Chord stab",
    { wave: "square", voices: 3, detune: 0.2, width: 0.7, attack: 0.002, decay: 0.12, sustain: 0.1, release: 0.2, length: 1, cutoff: 1500, resonance: 0.2, envAmount: 0.6 },
    { note: 60, gain: 0.35, range: [36, 84] },
  ),
  preset(
    "reese",
    "Reese bass",
    { voices: 2, detune: 0.35, width: 0.3, sub: 0.6, attack: 0.005, decay: 0.2, sustain: 0.9, release: 0.1, length: 4, cutoff: 900, resonance: 0.25, envAmount: 0.2 },
    { note: 36, gain: 0.55, choke: true, range: [24, 55] },
  ),
  preset(
    "sub",
    "Sub bass",
    { wave: "sine", decay: 0.1, sustain: 1, release: 0.08, length: 4 },
    { note: 36, gain: 0.7, choke: true, range: [24, 55] },
  ),
  preset(
    "acid",
    "Acid bass",
    { attack: 0.002, decay: 0.2, sustain: 0.2, release: 0.05, length: 1, cutoff: 300, resonance: 0.8, envAmount: 0.7, glide: 0.06 },
    { note: 48, gain: 0.45, choke: true, range: [28, 64] },
  ),
  preset(
    "chip",
    "Chiptune",
    { wave: "square", decay: 0.1, sustain: 0.6, release: 0.05, length: 1 },
    { note: 72, gain: 0.3, range: [48, 96] },
  ),
];

export const WAVES: { value: SynthWave; label: string }[] = [
  { value: "saw", label: "Saw" },
  { value: "square", label: "Square" },
  { value: "triangle", label: "Triangle" },
  { value: "sine", label: "Sine" },
];

export function synthPreset(id: string): SynthPreset | undefined {
  return SYNTH_PRESETS.find((p) => p.id === id);
}

function samePatch(a: SynthPatch, b: SynthPatch): boolean {
  return (Object.keys(a) as (keyof SynthPatch)[]).every((key) => a[key] === b[key]);
}

/** The preset a patch is, untouched, or undefined once it has been changed. */
export function presetOf(patch: SynthPatch): SynthPreset | undefined {
  return SYNTH_PRESETS.find((p) => samePatch(p.patch, patch));
}

/** What a row playing this patch is called: its preset's name, or "Synth (custom)". */
export function patchLabel(patch: SynthPatch): string {
  return presetOf(patch)?.label ?? "Synth (custom)";
}
