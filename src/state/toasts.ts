import { create } from "zustand";

import type { Entry } from "./history";

export interface ToastAction {
  label: string;
  run: () => void;
  /**
   * The undo step this action undoes. The button only shows while that step is
   * still the latest, so it can never undo something else.
   */
  entry?: Entry;
}

export interface Toast {
  id: number;
  kind: "info" | "error";
  message: string;
  action?: ToastAction;
  /** Who raised it, so it can be taken back when the problem clears. */
  source?: string;
}

interface ToastOptions {
  kind?: Toast["kind"];
  action?: ToastAction;
  source?: string;
  /** How long it stays up. Errors stay until dismissed unless given one. */
  durationMs?: number;
}

/** Messages that float over the session for a while: what just happened, or what went wrong. */
export const useToasts = create<{ toasts: Toast[] }>(() => ({ toasts: [] }));

/** At most this many at once; the oldest go first. */
const MAX_TOASTS = 4;
const INFO_MS = 4000;

let nextId = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

export function toast(message: string, options: ToastOptions = {}): number {
  const kind = options.kind ?? "info";
  const id = (nextId += 1);
  const current = useToasts.getState().toasts;
  // A source has one toast at a time: a new error replaces the last.
  current.filter((t) => options.source !== undefined && t.source === options.source).forEach((t) => clearTimer(t.id));
  const next = [
    ...current.filter((t) => options.source === undefined || t.source !== options.source),
    { id, kind, message, action: options.action, source: options.source },
  ];
  const overflow = next.slice(0, Math.max(0, next.length - MAX_TOASTS));
  overflow.forEach((t) => clearTimer(t.id));
  useToasts.setState({ toasts: next.slice(overflow.length) });
  const duration = options.durationMs ?? (kind === "info" ? INFO_MS : undefined);
  if (duration !== undefined) timers.set(id, setTimeout(() => dismiss(id), duration));
  return id;
}

function clearTimer(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
}

export function dismiss(id: number) {
  clearTimer(id);
  useToasts.setState({ toasts: useToasts.getState().toasts.filter((t) => t.id !== id) });
}

/** Takes back whatever `source` raised, as when the error it reported has cleared. */
export function dismissSource(source: string) {
  useToasts.getState().toasts.filter((t) => t.source === source).forEach((t) => dismiss(t.id));
}
