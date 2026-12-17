import type { PatternRow } from "../types";

/** The quietest a step can be set, so a lit step is never silent by accident. */
export const MIN_VELOCITY = 0.05;

/** How hard a step is hit: its own velocity, or full strength. */
export function velocityAt(row: PatternRow, index: number): number {
  return row.velocities?.[index] ?? 1;
}

/** Rounds to the 5% steps the editor offers, within the allowed range. */
export function quantizeVelocity(value: number): number {
  return Math.min(1, Math.max(MIN_VELOCITY, Math.round(value * 20) / 20));
}

/**
 * The row's velocities with one step's changed. Full strength is stored as
 * null, and a row with no softer steps drops the list, so plain patterns stay
 * exactly as they were.
 */
export function withVelocity(row: PatternRow, index: number, value: number | null): Pick<PatternRow, "velocities"> {
  const velocities = row.steps.map((_, i) => row.velocities?.[i] ?? null);
  velocities[index] = value === null || value >= 1 ? null : quantizeVelocity(value);
  return { velocities: velocities.some((v) => v !== null) ? velocities : undefined };
}

/**
 * Accents the beats: steps on a beat at full strength, the rest at `offbeat`.
 * Only lit steps change.
 */
export function accentBeats(row: PatternRow, offbeat = 0.65): Pick<PatternRow, "velocities"> {
  const velocities = row.steps.map((on, i) => {
    if (!on) return row.velocities?.[i] ?? null;
    return i % 4 === 0 ? null : quantizeVelocity(offbeat);
  });
  return { velocities: velocities.some((v) => v !== null) ? velocities : undefined };
}

/**
 * Nudges every lit step's velocity by up to `amount` either way, the way a
 * player never hits twice the same. `random` returns 0..1.
 */
export function humanize(row: PatternRow, amount = 0.15, random: () => number = Math.random): Pick<PatternRow, "velocities"> {
  const velocities = row.steps.map((on, i) => {
    const current = row.velocities?.[i] ?? 1;
    if (!on) return row.velocities?.[i] ?? null;
    const next = quantizeVelocity(current + (random() * 2 - 1) * amount);
    return next >= 1 ? null : next;
  });
  return { velocities: velocities.some((v) => v !== null) ? velocities : undefined };
}

/** Resets every step to full strength. */
export function flatten(): Pick<PatternRow, "velocities"> {
  return { velocities: undefined };
}
