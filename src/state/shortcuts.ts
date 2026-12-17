import { useEffect } from "react";

import { blockedByPrompt, runCommand, type CommandId } from "./commands";
import { hide, useDialogs } from "./dialogs";
import { arrowSelect, nudgePickedBeats } from "./editing";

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
  /** The command it runs (see `COMMANDS`), or its own handler when it needs the key. */
  command: CommandId | ((event: KeyboardEvent) => boolean | void);
}

/** Every keyboard shortcut in the session, in the order they are matched. */
export const SHORTCUTS: Shortcut[] = [
  { keys: ["z"], mod: true, shift: false, description: "Undo", command: "undo" },
  { keys: ["z"], mod: true, shift: true, description: "Redo", command: "redo" },
  // Windows and Linux habit; on a Mac ⌘Y is left alone.
  ...(IS_MAC ? [] : [{ keys: ["y"], mod: true, description: "Redo", command: "redo" as const }]),
  { keys: ["c"], mod: true, description: "Copy the selection", command: "copy" },
  { keys: ["x"], mod: true, description: "Cut the selection", command: "cut" },
  { keys: ["v"], mod: true, description: "Paste over the selection, or at the playhead", command: "paste" },
  { keys: ["r"], mod: true, description: "Repeat the selection…", command: "repeat" },
  { keys: ["s"], mod: true, shift: true, description: "Save as…", command: "save-as" },
  { keys: ["s"], mod: true, shift: false, description: "Save", command: "save" },
  { keys: ["o"], mod: true, description: "Open a project…", command: "open" },
  { keys: ["a"], mod: true, description: "Select the whole track", command: "select-track" },
  { keys: ["e"], mod: true, description: "Export…", command: "export" },
  { keys: [" "], description: "Play or pause", command: "play" },
  { keys: ["Backspace", "Delete"], description: "Delete the selection", command: "delete" },
  { keys: ["Escape"], description: "Clear the selection", command: "clear-selection" },
  { keys: ["+", "="], description: "Zoom in", command: "zoom-in" },
  { keys: ["-", "_"], description: "Zoom out", command: "zoom-out" },
  { keys: ["0"], description: "Fit the whole session", command: "fit" },
  {
    keys: ["ArrowLeft", "ArrowRight"],
    description: "Move the picked beats, or select from the playhead (Shift for bigger steps)",
    command: (event) => {
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      return nudgePickedBeats(direction, event.shiftKey) || arrowSelect(direction, event.shiftKey);
    },
  },
  { keys: ["Home"], description: "Go to the start", command: "go-start" },
  { keys: ["End"], description: "Go to the end", command: "go-end" },
  { keys: ["r", "R"], description: "Record…", command: "record" },
  { keys: ["l"], shift: false, description: "Loop on or off (loops the selection or the playhead's section if nothing is marked)", command: "loop" },
  { keys: ["L"], shift: true, description: "Loop the selection, or the section or bar at the playhead", command: "loop-here" },
];

function onKeyDown(event: KeyboardEvent) {
  if (blockedByPrompt()) {
    // The close prompt can still be dismissed from the keyboard.
    if (event.key === "Escape" && useDialogs.getState().closePrompt) hide("closePrompt");
    return;
  }
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;

  const mod = event.metaKey || event.ctrlKey;
  const key = mod ? event.key.toLowerCase() : event.key;
  const shortcut = SHORTCUTS.find(
    (s) =>
      !!s.mod === mod &&
      (s.shift === undefined || s.shift === event.shiftKey) &&
      s.keys.includes(key),
  );
  if (!shortcut) return;
  const result =
    typeof shortcut.command === "function" ? shortcut.command(event) : runCommand(shortcut.command, "keys");
  if (result === false) return;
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
