import { create } from "zustand";

import { measureLoudness, transportMeter, transportResetMeter } from "../lib/api";
import { targetById } from "../lib/loudness";
import type { LoudnessReading, LoudnessReport } from "../types";
import { useBeat } from "./beat";
import { isCancelled, runJob } from "./jobs";
import { useSession } from "./session";

const POLL_MS = 100;
const TARGET_KEY = "zwave.loudnessTarget";

function storedTarget(): string {
  try {
    return localStorage.getItem(TARGET_KEY) ?? "streaming";
  } catch {
    return "streaming";
  }
}

interface MeterState {
  /** The live reading, while something is watching it. */
  reading: LoudnessReading | null;
  /** Which of `LOUDNESS_TARGETS` the mix is aimed at. */
  targetId: string;
  /** The last whole-song measurement, and the master it was made with. */
  report: LoudnessReport | null;
  measuredWith: { gain: number; limiter: boolean } | null;
  measuring: boolean;
  error: string | null;
}

export const useMeter = create<MeterState>(() => ({
  reading: null,
  targetId: storedTarget(),
  report: null,
  measuredWith: null,
  measuring: false,
  error: null,
}));

let watchers = 0;
let timer = 0;

/**
 * Keeps `reading` fresh while at least one view shows it. Returns a function
 * that stops watching.
 */
export function watchMeter(): () => void {
  watchers += 1;
  if (watchers === 1) {
    const poll = async () => {
      try {
        const reading = await transportMeter();
        if (watchers > 0) useMeter.setState({ reading });
      } catch {
        /* Not running inside Tauri. */
      }
    };
    void poll();
    timer = window.setInterval(poll, POLL_MS);
  }
  return () => {
    watchers -= 1;
    if (watchers === 0) window.clearInterval(timer);
  };
}

export function resetMeter() {
  transportResetMeter().catch(() => {
    /* Not running inside Tauri. */
  });
}

export function setLoudnessTarget(targetId: string) {
  useMeter.setState({ targetId });
  try {
    localStorage.setItem(TARGET_KEY, targetId);
  } catch {
    /* Storage is off; the choice lasts for this run. */
  }
}

/**
 * Measures the whole song through the master bus as an export would write it,
 * and finds the master gain that reaches the current target.
 */
export async function measureSong(): Promise<void> {
  const { tracks } = useSession.getState();
  const { masterGain: gain, limiter } = useBeat.getState().beat;
  const target = targetById(useMeter.getState().targetId);
  useMeter.setState({ measuring: true, error: null });
  try {
    const report = await runJob("Measuring loudness", (job) =>
      measureLoudness(tracks, { gain, limiter }, target.lufs, job),
    );
    useMeter.setState({ report, measuredWith: { gain, limiter } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    useMeter.setState({ error: isCancelled(err) ? null : message });
  } finally {
    useMeter.setState({ measuring: false });
  }
}
