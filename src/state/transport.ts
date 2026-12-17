import { create } from "zustand";

import { transportPause, transportPlay, transportSeek, transportState } from "../lib/api";
import { loopedPosition } from "../lib/loop";
import { createPlayhead } from "../lib/playhead";
import type { TransportState } from "../types";
import { activeLoop } from "./loop";
import { sessionDuration, useSession } from "./session";

const POLL_MS = 120;

const IDLE: TransportState = {
  playing: false,
  positionSecs: 0,
  durationSecs: 0,
  ready: false,
  error: null,
  outputSampleRate: 0,
};

/**
 * The engine's transport, as last polled. Only changes when something besides
 * the position does; the position lives in `playhead`.
 */
export const useTransport = create<{ state: TransportState }>(() => ({ state: IDLE }));

/**
 * The playhead, advanced locally on every frame between polls. Asking the
 * backend every frame would be a lot of round trips for a number we can
 * predict exactly. See `Playhead` for why it isn't React state.
 */
export const playhead = createPlayhead();

let anchor = { position: 0, at: performance.now(), playing: false, duration: 0 };

/** Polls the engine and runs the playhead. Returns a function that stops both. */
export function startTransport(): () => void {
  let active = true;

  const poll = async () => {
    try {
      const next = await transportState();
      if (!active) return;
      const prev = useTransport.getState().state;
      if (!sameTransport(prev, next)) useTransport.setState({ state: next });
      anchor = {
        position: next.positionSecs,
        at: performance.now(),
        playing: next.playing,
        duration: next.durationSecs,
      };
    } catch {
      /* Not running inside Tauri. */
    }
  };
  void poll();
  const timer = window.setInterval(poll, POLL_MS);

  let frame = 0;
  const tick = () => {
    const { position: base, at, playing, duration } = anchor;
    const elapsed = playing ? (performance.now() - at) / 1000 : 0;
    // Goes round the loop as the engine will, rather than overshooting until the next poll.
    const position = loopedPosition(base, elapsed, activeLoop());
    playhead.set(Math.min(position, duration || position));
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);

  return () => {
    active = false;
    window.clearInterval(timer);
    cancelAnimationFrame(frame);
  };
}

/** Moves the local playhead immediately, without waiting for the next poll. */
export function anticipate(seconds: number) {
  anchor = { ...anchor, position: seconds, at: performance.now() };
  playhead.set(seconds);
}

/** Moves the playhead, kept within the session. */
export function seek(seconds: number) {
  const duration = sessionDuration(useSession.getState().tracks);
  const clamped = Math.min(Math.max(seconds, 0), duration);
  anticipate(clamped);
  void transportSeek(clamped);
}

/** Moves the playhead without clamping, for when the session has just grown. */
export function seekUnclamped(seconds: number) {
  anticipate(seconds);
  void transportSeek(seconds);
}

export function pause() {
  void transportPause();
}

/** Plays from the playhead, or to `until` and stops there. */
export function play(until?: number) {
  void transportPlay(until);
}

/**
 * Whether two polls say the same thing. The position is left out: it moves on
 * every poll while playing, and the playhead store already carries it.
 */
function sameTransport(a: TransportState, b: TransportState): boolean {
  return (
    a.playing === b.playing &&
    a.durationSecs === b.durationSecs &&
    a.ready === b.ready &&
    a.error === b.error &&
    a.outputSampleRate === b.outputSampleRate
  );
}
