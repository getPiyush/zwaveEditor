import { create } from "zustand";

import { clampView, zoomView } from "../lib/waveform";
import type { TuneDrop, ViewRange } from "../types";
import { sessionDuration, useSession } from "./session";
import { playhead, useTransport } from "./transport";

interface ViewState {
  /** The span of the session on screen, in seconds. */
  view: ViewRange;
  /** Keep the playhead on screen while playing; off once the user scrolls away. */
  followPlayhead: boolean;
  /** The session time under the pointer, if it is over the timeline. */
  hoverTime: number | null;
  /** Where the tune being dragged out of the panel would land right now. */
  tuneDrop: TuneDrop | null;
}

export const useView = create<ViewState>(() => ({
  view: { start: 0, end: 1 },
  followPlayhead: true,
  hoverTime: null,
  tuneDrop: null,
}));

const get = useView.getState;
const set = useView.setState;

const duration = () => sessionDuration(useSession.getState().tracks);

export function changeView(next: ViewRange) {
  set({ view: clampView(next, duration()) });
}

export function zoomBy(factor: number) {
  set({ view: zoomView(get().view, factor, 0.5, duration()) });
}

export function fitAll() {
  set({ view: { start: 0, end: Math.max(duration(), 0.001) } });
}

export function setFollowPlayhead(followPlayhead: boolean) {
  set({ followPlayhead });
}

export function setHoverTime(hoverTime: number | null) {
  set({ hoverTime });
}

export function setTuneDrop(tuneDrop: TuneDrop | null) {
  set({ tuneDrop });
}

/**
 * Refits when the session grows, but only for someone who was already looking
 * at the whole thing; a zoomed-in view stays where it is. Returns a cleanup.
 */
export function refitOnGrowth(): () => void {
  // The session length the view was last fitted to.
  let fitted: number | null = null;
  const refit = () => {
    const length = duration();
    if (fitted === length) return;
    const { view } = get();
    const wasShowingEverything = fitted === null || view.end >= fitted - 0.001;
    fitted = length;
    set({ view: wasShowingEverything ? { start: 0, end: Math.max(length, 0.001) } : clampView(view, length) });
  };
  refit();
  return useSession.subscribe((state, prev) => {
    if (state.tracks !== prev.tracks) refit();
  });
}

/**
 * Keeps the playhead on screen while playing, unless the user has scrolled
 * away. Listens to the playhead instead of re-rendering on it; only turning
 * the page changes state. Returns a cleanup.
 */
export function followPlayheadWhilePlaying(): () => void {
  let unsubscribe: (() => void) | null = null;

  const follow = () => {
    const position = playhead.get();
    const { view } = get();
    if (position >= view.start && position <= view.end) return;
    const span = view.end - view.start;
    set({ view: clampView({ start: position, end: position + span }, duration()) });
  };

  const update = () => {
    const active = useTransport.getState().state.playing && get().followPlayhead;
    if (active && !unsubscribe) {
      follow();
      unsubscribe = playhead.subscribe(follow);
    } else if (!active && unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };

  update();
  const stopTransport = useTransport.subscribe(update);
  const stopView = useView.subscribe((state, prev) => {
    if (state.followPlayhead !== prev.followPlayhead) update();
  });
  return () => {
    stopTransport();
    stopView();
    unsubscribe?.();
  };
}
