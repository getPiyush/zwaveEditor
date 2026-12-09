import { useSyncExternalStore } from "react";

/**
 * The playhead position, in seconds, kept outside React state.
 *
 * It changes on every animation frame during playback. Held in a component's
 * state, that re-renders the whole session screen 60 times a second. Instead,
 * only what shows the playhead subscribes (`usePlayhead`, `PlayheadText`), and
 * callbacks read it with `get()` when they run.
 */
export interface Playhead {
  get(): number;
  subscribe(listener: () => void): () => void;
}

export interface WritablePlayhead extends Playhead {
  set(seconds: number): void;
}

export function createPlayhead(initial = 0): WritablePlayhead {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(seconds) {
      if (seconds === value) return;
      value = seconds;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Re-renders the calling component whenever the playhead moves. Keep it in small components. */
export function usePlayhead(playhead: Playhead): number {
  return useSyncExternalStore(playhead.subscribe, playhead.get);
}
