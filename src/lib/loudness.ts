import type { LoudnessReading } from "../types";

/** Where a mix is headed, and the loudness and peak it should meet there. */
export interface LoudnessTarget {
  id: string;
  label: string;
  /** Integrated loudness, in LUFS. */
  lufs: number;
  /** The highest true peak, in dBTP. */
  peak: number;
  /** What happens to a track that is louder than the target. */
  louder: string;
  /** ...and to one that is quieter. */
  quieter: string;
}

export const LOUDNESS_TARGETS: LoudnessTarget[] = [
  {
    id: "streaming",
    label: "Streaming (Spotify, YouTube, Tidal)",
    lufs: -14,
    peak: -1,
    louder: "the service turns it down, so the extra loudness only costs dynamics",
    quieter: "it plays quieter than other songs",
  },
  {
    id: "apple",
    label: "Apple Music",
    lufs: -16,
    peak: -1,
    louder: "Apple Music turns it down, so the extra loudness only costs dynamics",
    quieter: "it plays quieter than other songs",
  },
  {
    id: "club",
    label: "Club / DJ (loud EDM master)",
    lufs: -8,
    peak: -0.3,
    louder: "it is pushed hard; listen for pumping and distortion",
    quieter: "it sounds weaker than other tracks in a DJ set",
  },
  {
    id: "broadcast",
    label: "Broadcast (EBU R128)",
    lufs: -23,
    peak: -1,
    louder: "it is over the broadcast limit and will be turned down or rejected",
    quieter: "it is under the broadcast level",
  },
];

export const DEFAULT_TARGET = LOUDNESS_TARGETS[0];

export function targetById(id: string | null | undefined): LoudnessTarget {
  return LOUDNESS_TARGETS.find((target) => target.id === id) ?? DEFAULT_TARGET;
}

/** The meter's scale, in LUFS / dBFS. */
export const METER_FLOOR = -42;
export const METER_CEILING = 0;

/** Where a level sits along a meter, from 0 (the floor or silence) to 1. */
export function meterFraction(db: number | null | undefined, floor = METER_FLOOR, ceiling = METER_CEILING): number {
  if (db === null || db === undefined || !Number.isFinite(db)) return 0;
  return Math.min(1, Math.max(0, (db - floor) / (ceiling - floor)));
}

/** A level to one decimal, with a real minus sign, or a dash for none. */
export function formatDb(db: number | null | undefined, signed = false): string {
  if (db === null || db === undefined || !Number.isFinite(db)) return "—";
  const rounded = Math.round(db * 10) / 10;
  const text = Math.abs(rounded).toFixed(1);
  if (rounded < 0) return `−${text}`;
  return signed && rounded > 0 ? `+${text}` : text;
}

export function gainToDb(gain: number): number {
  return gain > 0 ? 20 * Math.log10(gain) : -Infinity;
}

export function dbToGain(db: number): number {
  return 10 ** (db / 20);
}

/** A length as m:ss, for how much the meter has heard. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** How close to a target counts as on it, in LU. */
export const ON_TARGET_LU = 1;

export type VerdictTone = "good" | "warn" | "bad";

export interface Verdict {
  tone: VerdictTone;
  text: string;
}

/**
 * What a reading means for a target, worst first: clipping, then peaks over
 * the ceiling, then loudness off target. Empty with nothing measured yet.
 */
export function verdicts(reading: LoudnessReading | null, target: LoudnessTarget): Verdict[] {
  if (!reading) return [];
  const out: Verdict[] = [];
  if (reading.clips > 0) {
    out.push({
      tone: "bad",
      text: `${reading.clips.toLocaleString()} ${reading.clips === 1 ? "sample clips" : "samples clip"}: turn the master down or switch on the limiter.`,
    });
  }
  if (reading.truePeak !== null && reading.truePeak > target.peak) {
    out.push({
      tone: reading.truePeak > 0 ? "bad" : "warn",
      text: `True peak ${formatDb(reading.truePeak)} dBTP is over ${formatDb(target.peak)}: it may distort once encoded to MP3 or AAC.`,
    });
  }
  const integrated = reading.integrated;
  if (integrated === null) return out;
  const off = integrated - target.lufs;
  if (Math.abs(off) <= ON_TARGET_LU) {
    out.push({ tone: "good", text: `On target for ${target.label.replace(/ \(.*\)$/, "")}.` });
  } else {
    const amount = `${formatDb(Math.abs(off))} LU ${off > 0 ? "louder" : "quieter"}`;
    out.push({
      tone: "warn",
      text: `${amount} than ${formatDb(target.lufs)} LUFS: ${off > 0 ? target.louder : target.quieter}.`,
    });
  }
  return out;
}

/**
 * An SVG path through the loudness curve, `null` gaps (silence) breaking
 * it, on a `width` × `height` box whose top is the meter's ceiling.
 */
export function curvePath(
  curve: (number | null)[],
  width: number,
  height: number,
  floor = METER_FLOOR,
  ceiling = METER_CEILING,
): string {
  if (curve.length === 0) return "";
  const step = curve.length > 1 ? width / (curve.length - 1) : 0;
  let path = "";
  let drawing = false;
  curve.forEach((value, i) => {
    if (value === null) {
      drawing = false;
      return;
    }
    const x = (i * step).toFixed(1);
    const y = ((1 - meterFraction(value, floor, ceiling)) * height).toFixed(1);
    path += `${drawing ? "L" : "M"}${x} ${y}`;
    drawing = true;
  });
  return path;
}
