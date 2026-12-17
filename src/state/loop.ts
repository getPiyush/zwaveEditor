import { create } from "zustand";

import { transportSetLoop } from "../lib/api";
import { MIN_LOOP_SECONDS, type LoopRegion } from "../lib/loop";

interface LoopState {
  /** The stretch marked to loop, kept while looping is switched off. */
  region: LoopRegion | null;
  enabled: boolean;
}

/** The loop region: a stretch of the session that playback goes round. */
export const useLoop = create<LoopState>(() => ({ region: null, enabled: false }));

/** The loop the engine is playing, or null. */
export function activeLoop(): LoopRegion | null {
  const { region, enabled } = useLoop.getState();
  return enabled && region ? region : null;
}

/** Marks a stretch to loop and switches looping on. Too short a stretch clears it. */
export function setLoop(region: LoopRegion | null) {
  if (!region || region.end - region.start < MIN_LOOP_SECONDS) {
    useLoop.setState({ region: null, enabled: false });
    return;
  }
  useLoop.setState({ region, enabled: true });
}

/** Moves or resizes the loop, leaving it on or off. Too short a stretch is ignored. */
export function moveLoop(region: LoopRegion) {
  if (region.end - region.start < MIN_LOOP_SECONDS) return;
  useLoop.setState({ region });
}

/** Switches looping on or off, keeping the region. Returns false with nothing marked. */
export function toggleLoop(): boolean {
  const { region, enabled } = useLoop.getState();
  if (!region) return false;
  useLoop.setState({ enabled: !enabled });
  return true;
}

export function clearLoop() {
  useLoop.setState({ region: null, enabled: false });
}

// The engine follows whatever the store says.
useLoop.subscribe((state, prev) => {
  if (state.region === prev.region && state.enabled === prev.enabled) return;
  void transportSetLoop(state.enabled ? state.region : null).catch(() => {
    /* Not running inside Tauri. */
  });
});
