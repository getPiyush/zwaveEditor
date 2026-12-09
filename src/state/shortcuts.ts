import { useEffect } from "react";

import { hide, recoveryPromptOpen, setRemovingClipId, show, useDialogs } from "./dialogs";
import {
  applyEdit,
  arrowSelect,
  canPaste,
  copy,
  paste,
  redo,
  selectAll,
  setSelection,
  undo,
  useEditing,
} from "./editing";
import { togglePlay } from "./playback";
import { openProjectDialog, quickSave, saveAs } from "./project";
import { sessionDuration, useSession } from "./session";
import { seek, useTransport } from "./transport";
import { fitAll, zoomBy } from "./view";

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** A shortcut as this platform writes it: ⌘⇧S on a Mac, Ctrl+Shift+S elsewhere. */
export function shortcutLabel(key: string, shift = false): string {
  return IS_MAC ? `⌘${shift ? "⇧" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
}

interface Shortcut {
  /** `event.key` values that trigger it; lower case for ⌘/Ctrl shortcuts. */
  keys: string[];
  /** Needs ⌘ (Mac) or Ctrl. A ⌘/Ctrl press only ever matches these. */
  mod?: boolean;
  /** True or false to require Shift held or not; left out, either. */
  shift?: boolean;
  /** What it does, for a shortcut sheet. */
  description: string;
  /** Does the work. Returning false means it didn't apply, so the key is left alone. */
  run: (event: KeyboardEvent) => boolean | void;
}

const hasSelection = () => useEditing.getState().selection !== null;

/** Runs `action` only if `applies()`; otherwise the key is left alone. */
const when =
  (applies: () => boolean, action: () => unknown) =>
  (): boolean => {
    if (!applies()) return false;
    void action();
    return true;
  };

/** Every keyboard shortcut in the session, in the order they are matched. */
export const SHORTCUTS: Shortcut[] = [
  { keys: ["z"], mod: true, shift: false, description: "Undo", run: () => void undo() },
  { keys: ["z"], mod: true, shift: true, description: "Redo", run: () => void redo() },
  // Windows and Linux habit; on a Mac ⌘Y is left alone.
  ...(IS_MAC ? [] : [{ keys: ["y"], mod: true, description: "Redo", run: () => void redo() }]),
  { keys: ["c"], mod: true, description: "Copy the selection", run: when(hasSelection, () => copy(false)) },
  { keys: ["x"], mod: true, description: "Cut the selection", run: when(hasSelection, () => copy(true)) },
  {
    keys: ["v"],
    mod: true,
    description: "Paste over the selection, or at the playhead",
    run: when(() => canPaste(), paste),
  },
  { keys: ["r"], mod: true, description: "Repeat the selection…", run: when(hasSelection, () => show("repeat")) },
  { keys: ["s"], mod: true, shift: true, description: "Save as…", run: saveAs },
  { keys: ["s"], mod: true, shift: false, description: "Save", run: () => void quickSave() },
  { keys: ["o"], mod: true, description: "Open a project…", run: openProjectDialog },
  { keys: ["a"], mod: true, description: "Select the whole track", run: selectAll },
  {
    keys: ["e"],
    mod: true,
    description: "Export…",
    run: () => {
      if (useSession.getState().tracks.some((track) => track.inMaster)) show("export");
    },
  },
  { keys: [" "], description: "Play or pause", run: togglePlay },
  { keys: ["Backspace", "Delete"], description: "Delete the selection", run: () => void applyEdit("delete") },
  { keys: ["Escape"], description: "Clear the selection", run: () => setSelection(null) },
  { keys: ["+", "="], description: "Zoom in", run: () => zoomBy(0.5) },
  { keys: ["-", "_"], description: "Zoom out", run: () => zoomBy(2) },
  { keys: ["0"], description: "Fit the whole session", run: fitAll },
  {
    keys: ["ArrowLeft", "ArrowRight"],
    description: "Select from the playhead (Shift for bigger steps)",
    run: (event) => arrowSelect(event.key === "ArrowLeft" ? -1 : 1, event.shiftKey),
  },
  { keys: ["Home"], description: "Go to the start", run: () => seek(0) },
  {
    keys: ["End"],
    description: "Go to the end",
    run: () => seek(sessionDuration(useSession.getState().tracks)),
  },
  {
    keys: ["r", "R"],
    description: "Record…",
    run: () => {
      const { ready, playing } = useTransport.getState().state;
      if (ready && !playing) show("recording");
    },
  },
];

/**
 * While a question is open, nothing else should touch the session. Returns
 * true when the key was dealt with (or swallowed) here.
 */
function handledByPrompt(event: KeyboardEvent): boolean {
  if (recoveryPromptOpen()) return true;
  const { closePrompt, removingClipId } = useDialogs.getState();
  if (closePrompt) {
    if (event.key === "Escape") hide("closePrompt");
    return true;
  }
  if (removingClipId !== null) {
    if (event.key === "Escape") setRemovingClipId(null);
    return true;
  }
  return false;
}

function onKeyDown(event: KeyboardEvent) {
  if (handledByPrompt(event)) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;

  const mod = event.metaKey || event.ctrlKey;
  const key = mod ? event.key.toLowerCase() : event.key;
  const shortcut = SHORTCUTS.find(
    (s) =>
      !!s.mod === mod &&
      (s.shift === undefined || s.shift === event.shiftKey) &&
      s.keys.includes(key),
  );
  if (!shortcut || shortcut.run(event) === false) return;
  event.preventDefault();
}

/**
 * Listens for the session's keyboard shortcuts. Everything is read from the
 * stores when a key is pressed, so the listener is added once.
 */
export function useShortcuts() {
  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
