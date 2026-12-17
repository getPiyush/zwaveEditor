import type { CompSettings, DriveSettings, EqSettings, TrackFx } from "../types";

/** The longest delay time offered. Mirrors `MAX_DELAY_SECONDS` in `fx.rs`. */
export const MAX_DELAY_SECONDS = 2;

/**
 * What the panel starts from: every effect off, with wet and feedback at
 * levels that sound right the moment a reverb or delay is turned up.
 */
export const DEFAULT_FX: TrackFx = {
  reverb: 0,
  delay: 0,
  feedback: 0.35,
  wet: 0.3,
  dry: 1,
  duck: 0,
  duckRelease: 0.5,
  bpm: 0,
  eq: { low: 0, mid: 0, midHz: 1000, high: 0 },
  drive: { amount: 0, mode: "soft", mix: 1 },
  comp: { threshold: -18, ratio: 1, attack: 10, release: 120, makeup: 0 },
};

/** Settings with every missing part filled in, as the engine reads them. */
export function fullFx(fx: TrackFx | undefined): TrackFx {
  if (!fx) return DEFAULT_FX;
  return {
    ...DEFAULT_FX,
    ...fx,
    eq: { ...DEFAULT_FX.eq, ...fx.eq },
    drive: { ...DEFAULT_FX.drive, ...fx.drive },
    comp: { ...DEFAULT_FX.comp, ...fx.comp },
  };
}

/** Mirrors the `is_active` checks in `tone.rs`. */
export const eqIsActive = (eq: EqSettings | undefined) => !!eq && (eq.low !== 0 || eq.mid !== 0 || eq.high !== 0);
export const driveIsActive = (drive: DriveSettings | undefined) => !!drive && drive.amount > 0 && drive.mix > 0;
export const compIsActive = (comp: CompSettings | undefined) => !!comp && comp.ratio > 1;

/** How long a duck can take to recover, in beats. Mirrors `fx.rs`. */
export const MIN_DUCK_RELEASE = 0.05;
export const MAX_DUCK_RELEASE = 1;

// The session tempo, which ducking follows. Kept here rather than in a track's
// settings so changing the tempo moves every pump with it.
let tempo = 0;

/** Sets the tempo the engine is told ducking follows. */
export function setFxTempo(bpm: number) {
  tempo = bpm;
}

/** A track's effects as the engine gets them: with the session tempo filled in. */
export function withTempo(fx: TrackFx | undefined): TrackFx | null {
  return fx ? { ...fx, bpm: tempo } : null;
}

/** Whether these settings change the sound. Mirrors `TrackFx::is_active`. */
export function fxIsActive(fx: TrackFx | undefined): boolean {
  if (!fx) return false;
  return (
    (fx.wet > 0 && (fx.reverb > 0 || fx.delay > 0)) ||
    (fx.duck ?? 0) > 0 ||
    fx.dry !== 1 ||
    eqIsActive(fx.eq) ||
    driveIsActive(fx.drive) ||
    compIsActive(fx.comp)
  );
}
