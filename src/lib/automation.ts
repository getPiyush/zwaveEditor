import type { AutomationLane, AutomationParam, AutomationPoint, TrackFx } from "../types";
import { DEFAULT_FX } from "./fx";

/** The settings a lane can change, as the lane picker names them. */
export const AUTOMATION_PARAMS: { param: AutomationParam; label: string; hint: string }[] = [
  { param: "lowpass", label: "Low-pass filter", hint: "Sweep it up through a build to open into the drop" },
  { param: "highpass", label: "High-pass filter", hint: "Thin a track out before a drop, or for a breakdown" },
  { param: "volume", label: "Volume", hint: "Fade in, fade out, or swell" },
];

/** The value at which a setting changes nothing. Mirrors `Param::neutral` in `fx.rs`. */
export function neutral(param: AutomationParam): number {
  return param === "highpass" ? 0 : 1;
}

// The filter ranges, on a log scale. Mirror the constants in `fx.rs`.
const LOWPASS: [number, number] = [40, 20000];
const HIGHPASS: [number, number] = [20, 8000];

function logScale([low, high]: [number, number], value: number): number {
  return low * Math.pow(high / low, value);
}

function hz(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)} kHz` : `${Math.round(value)} Hz`;
}

/** A lane value as it is heard: a level, or a cutoff. */
export function formatValue(param: AutomationParam, value: number): string {
  switch (param) {
    case "volume":
      return value <= 0 ? "silent" : `${Math.round(value * 100)}%`;
    case "lowpass":
      return value >= 0.999 ? "open" : hz(logScale(LOWPASS, value));
    case "highpass":
      return value <= 0.001 ? "off" : hz(logScale(HIGHPASS, value));
  }
}

export function laneOf(fx: TrackFx | undefined, param: AutomationParam): AutomationPoint[] {
  return fx?.lanes?.find((lane) => lane.param === param)?.points ?? [];
}

/** Which settings a track has lanes for. */
export function automatedParams(fx: TrackFx | undefined): AutomationParam[] {
  return (fx?.lanes ?? []).filter((lane) => lane.points.length > 0).map((lane) => lane.param);
}

/**
 * A track's effects with one lane's points replaced; no points removes the
 * lane. Points are kept in time order.
 */
export function withLane(fx: TrackFx | undefined, param: AutomationParam, points: AutomationPoint[]): TrackFx {
  const base = fx ?? DEFAULT_FX;
  const others = (base.lanes ?? []).filter((lane) => lane.param !== param);
  const sorted = [...points].sort((a, b) => a.time - b.time);
  const lanes: AutomationLane[] = sorted.length > 0 ? [...others, { param, points: sorted }] : others;
  return { ...base, lanes };
}

/** A lane's value at `time` seconds into the track. Mirrors `Lane::value_at` in `fx.rs`. */
export function valueAt(param: AutomationParam, points: AutomationPoint[], time: number): number {
  if (points.length === 0) return neutral(param);
  if (time <= points[0].time) return points[0].value;
  const last = points[points.length - 1];
  if (time >= last.time) return last.value;
  const after = points.findIndex((p) => p.time > time);
  const a = points[after - 1];
  const b = points[after];
  return a.value + ((b.value - a.value) * (time - a.time)) / Math.max(b.time - a.time, 1e-6);
}
