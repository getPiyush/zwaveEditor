/**
 * The EQ, distortion and compressor as the FX panel shows them: their curves,
 * drawn from the same formulas `tone.rs` runs, and starting points.
 */
import type { CompSettings, DriveMode, DriveSettings, EqSettings } from "../types";

/** Mirrors `tone.rs`. */
export const MAX_EQ_DB = 12;
export const MIN_MID_HZ = 150;
export const MAX_MID_HZ = 8000;
const LOW_SHELF_HZ = 120;
const HIGH_SHELF_HZ = 8000;
const MID_Q = 0.9;
const KNEE_DB = 6;
/** The rate the curve is drawn for; the shape barely changes with it. */
const RATE = 48000;

type Coeffs = [b0: number, b1: number, b2: number, a0: number, a1: number, a2: number];

function shelf(high: boolean, hz: number, db: number): Coeffs {
  const a = Math.pow(10, db / 40);
  const w = (2 * Math.PI * hz) / RATE;
  const cos = Math.cos(w);
  const alpha = (Math.sin(w) / 2) * Math.SQRT2;
  const root = 2 * Math.sqrt(a) * alpha;
  return high
    ? [
        a * (a + 1 + (a - 1) * cos + root),
        -2 * a * (a - 1 + (a + 1) * cos),
        a * (a + 1 + (a - 1) * cos - root),
        a + 1 - (a - 1) * cos + root,
        2 * (a - 1 - (a + 1) * cos),
        a + 1 - (a - 1) * cos - root,
      ]
    : [
        a * (a + 1 - (a - 1) * cos + root),
        2 * a * (a - 1 - (a + 1) * cos),
        a * (a + 1 - (a - 1) * cos - root),
        a + 1 + (a - 1) * cos + root,
        -2 * (a - 1 + (a + 1) * cos),
        a + 1 + (a - 1) * cos - root,
      ];
}

function bell(hz: number, db: number): Coeffs {
  const a = Math.pow(10, db / 40);
  const w = (2 * Math.PI * hz) / RATE;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * MID_Q);
  return [1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a];
}

/** A biquad's gain at `hz`, in dB. */
function gainDb([b0, b1, b2, a0, a1, a2]: Coeffs, hz: number): number {
  const w = (2 * Math.PI * hz) / RATE;
  const [c1, s1, c2, s2] = [Math.cos(w), Math.sin(w), Math.cos(2 * w), Math.sin(2 * w)];
  const num = Math.hypot(b0 + b1 * c1 + b2 * c2, b1 * s1 + b2 * s2);
  const den = Math.hypot(a0 + a1 * c1 + a2 * c2, a1 * s1 + a2 * s2);
  return 20 * Math.log10(num / den);
}

/** The EQ's total gain at `hz`, in dB. */
export function eqResponse(eq: EqSettings, hz: number): number {
  return (
    gainDb(shelf(false, LOW_SHELF_HZ, eq.low), hz) +
    gainDb(bell(eq.midHz, eq.mid), hz) +
    gainDb(shelf(true, HIGH_SHELF_HZ, eq.high), hz)
  );
}

/** How much the compressor turns a steady level down, in dB. Mirrors `Comp::reduction_db`. */
export function compReduction(comp: CompSettings, levelDb: number): number {
  const slope = 1 / comp.ratio - 1;
  const over = levelDb - comp.threshold;
  if (2 * over < -KNEE_DB) return 0;
  if (2 * Math.abs(over) <= KNEE_DB) return (slope * (over + KNEE_DB / 2) ** 2) / (2 * KNEE_DB);
  return slope * over;
}

/** The level that comes out for a level going in, both in dB. */
export function compOutput(comp: CompSettings, levelDb: number): number {
  return levelDb + compReduction(comp, levelDb) + comp.makeup;
}

export function formatHz(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)} kHz` : `${Math.round(hz)} Hz`;
}

export function formatDb(db: number): string {
  if (Math.abs(db) < 0.05) return "0 dB";
  return `${db > 0 ? "+" : "−"}${Math.abs(db).toFixed(1)} dB`;
}

// The mid frequency slider runs on a log scale: 0..1 maps MIN_MID_HZ..MAX_MID_HZ.
export const toMidHz = (x: number) => Math.round(MIN_MID_HZ * Math.pow(MAX_MID_HZ / MIN_MID_HZ, x));
export const fromMidHz = (hz: number) => Math.log(hz / MIN_MID_HZ) / Math.log(MAX_MID_HZ / MIN_MID_HZ);

export const DRIVE_MODES: { value: DriveMode; label: string; title: string }[] = [
  { value: "soft", label: "Soft", title: "Warm saturation that rounds the peaks off: tape and tubes" },
  { value: "hard", label: "Hard", title: "A hard clip: square-edged and aggressive" },
  { value: "fold", label: "Fold", title: "A wavefolder: peaks fold back, adding metallic, buzzy harmonics" },
  { value: "crush", label: "Crush", title: "Fewer bits and a lower sample rate: lo-fi, retro grit" },
];

export interface Preset<T> {
  label: string;
  title: string;
  settings: T;
}

export const EQ_PRESETS: Preset<EqSettings>[] = [
  { label: "Cut mud", title: "Clears the boxy low mids that cloud a mix", settings: { low: 0, mid: -4, midHz: 300, high: 0 } },
  { label: "Bright", title: "Air on top, for leads and vocals", settings: { low: 0, mid: 0, midHz: 1000, high: 5 } },
  { label: "Bass boost", title: "More weight down low", settings: { low: 6, mid: 0, midHz: 1000, high: 0 } },
  { label: "Make room", title: "Thins the lows so the kick and bass have space: for pads and chords", settings: { low: -10, mid: 0, midHz: 1000, high: 2 } },
  { label: "Telephone", title: "Lows and highs gone, mids pushed: a radio effect for intros", settings: { low: -12, mid: 6, midHz: 1500, high: -12 } },
];

export const DRIVE_PRESETS: Preset<DriveSettings>[] = [
  { label: "Warm", title: "A touch of saturation that thickens without sounding distorted", settings: { amount: 0.2, mode: "soft", mix: 1 } },
  { label: "Grit", title: "Driven and crunchy, for basses and drums", settings: { amount: 0.5, mode: "hard", mix: 0.7 } },
  { label: "Growl", title: "Folded harmonics for dubstep and mid-bass", settings: { amount: 0.6, mode: "fold", mix: 1 } },
  { label: "Lo-fi", title: "Crushed and retro, blended with the clean sound", settings: { amount: 0.55, mode: "crush", mix: 0.6 } },
];

export const COMP_PRESETS: Preset<CompSettings>[] = [
  { label: "Glue", title: "Gentle and slow: pulls a group of sounds together", settings: { threshold: -18, ratio: 2, attack: 30, release: 200, makeup: 3 } },
  { label: "Punch", title: "Lets the hit through, then clamps: drums that snap", settings: { threshold: -20, ratio: 4, attack: 15, release: 100, makeup: 5 } },
  { label: "Vocal", title: "Evens a voice out so every word sits forward", settings: { threshold: -24, ratio: 3, attack: 5, release: 150, makeup: 6 } },
  { label: "Squash", title: "Heavy and fast: loud, flat and in your face", settings: { threshold: -30, ratio: 10, attack: 1, release: 60, makeup: 12 } },
];

/** Whether two settings are the same, for lighting a preset's button. */
export function sameSettings<T extends object>(a: T, b: T): boolean {
  return (Object.keys(b) as (keyof T)[]).every((key) => {
    const [x, y] = [a[key], b[key]];
    return typeof x === "number" && typeof y === "number" ? Math.abs(x - y) < 1e-3 : x === y;
  });
}
