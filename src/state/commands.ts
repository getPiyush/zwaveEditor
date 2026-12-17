import { recoveryPromptOpen, show, toggle, useDialogs } from "./dialogs";
import { applyEdit, canPaste, clearPickedBeats, copy, paste, redo, selectAll, setSelection, undo, useEditing } from "./editing";
import { redoLabelNow as redoLabel, undoLabelNow as undoLabel } from "./history";
import { stopPlayback, togglePlay } from "./playback";
import { closeEverything, openProjectDialog, quickSave, saveAs } from "./project";
import { canSave, sessionDuration, useSession } from "./session";
import { playhead, seek, useTransport } from "./transport";
import { loopAround } from "../lib/loop";
import { useBeat } from "./beat";
import { setLoop, toggleLoop, useLoop } from "./loop";
import { fitAll, zoomBy } from "./view";

/**
 * Every command the session offers by name: what the keyboard shortcuts and
 * the native menu run. One place for what each does and when it applies, so
 * the two never drift apart.
 */
export interface Command {
  /**
   * Does the work. Returning false means it didn't apply (nothing selected,
   * say), so a key press is left for the browser.
   */
  run: () => boolean | void;
  /** Whether it applies right now; the menu greys it out otherwise. Always, if left out. */
  enabled?: () => boolean;
  /** Its label right now, when that depends on the state (Undo names its step). */
  label?: () => string | undefined;
}

const session = () => useSession.getState();
const hasSelection = () => useEditing.getState().selection !== null;
const hasDuration = () => sessionDuration(session().tracks) > 0;
const transport = () => useTransport.getState().state;
const insideStem = () => session().stemTrail.length > 0;

/** Runs `action` if `applies()`, reporting whether it did. */
const when =
  (applies: () => boolean, action: () => unknown) =>
  (): boolean => {
    if (!applies()) return false;
    void action();
    return true;
  };

export const COMMANDS = {
  // File
  "add-track": { run: () => show("addTrack"), enabled: () => session().importing === null },
  open: { run: openProjectDialog, enabled: () => !insideStem() },
  save: { run: () => void quickSave(), enabled: () => canSave(session()) },
  "save-as": { run: saveAs, enabled: () => canSave(session()) },
  export: {
    run: () => {
      if (session().tracks.some((t) => t.inMaster)) show("export");
    },
    enabled: () => session().tracks.some((t) => t.inMaster),
  },
  "close-all": {
    run: closeEverything,
    enabled: () => !insideStem() && (session().tracks.length > 0 || session().patterns.length > 0),
  },

  // Edit
  undo: {
    run: () => void undo(),
    enabled: () => undoLabel() !== null && !session().mixingStem,
    label: () => (undoLabel() ? `Undo ${undoLabel()}` : "Undo"),
  },
  redo: {
    run: () => void redo(),
    enabled: () => redoLabel() !== null && !session().mixingStem,
    label: () => (redoLabel() ? `Redo ${redoLabel()}` : "Redo"),
  },
  copy: { run: when(hasSelection, () => copy(false)), enabled: hasSelection },
  cut: { run: when(hasSelection, () => copy(true)), enabled: hasSelection },
  paste: { run: when(() => canPaste(), paste), enabled: () => canPaste() },
  "select-track": { run: selectAll },
  delete: { run: () => void applyEdit("delete"), enabled: hasSelection },
  crop: { run: when(hasSelection, () => applyEdit("crop")), enabled: hasSelection },
  repeat: { run: when(hasSelection, () => show("repeat")), enabled: hasSelection },
  adjust: { run: when(hasSelection, () => show("adjustWave")), enabled: hasSelection },
  "clear-selection": {
    run: () => {
      setSelection(null);
      clearPickedBeats();
    },
  },

  // View
  "zoom-in": { run: () => zoomBy(0.5), enabled: hasDuration },
  "zoom-out": { run: () => zoomBy(2), enabled: hasDuration },
  fit: { run: fitAll, enabled: hasDuration },
  tunes: {
    run: () => toggle("tunes"),
    label: () => (useDialogs.getState().tunes ? "Hide Quick Tunes" : "Show Quick Tunes"),
  },
  "transport-panel": {
    run: () => toggle("transportPanel"),
    label: () => (useDialogs.getState().transportPanel ? "Hide Transport Panel" : "Show Transport Panel"),
  },

  // Transport
  play: { run: togglePlay, enabled: () => transport().ready && hasDuration() },
  stop: { run: stopPlayback, enabled: () => transport().ready },
  record: {
    run: () => {
      const { ready, playing } = transport();
      if (ready && !playing) show("recording");
    },
    enabled: () => transport().ready && !transport().playing,
  },
  loop: {
    run: () => {
      if (!toggleLoop()) loopHere();
    },
    enabled: hasDuration,
    label: () => (useLoop.getState().enabled ? "Stop Looping" : "Loop"),
  },
  "loop-here": { run: loopHere, enabled: hasDuration },
  "go-start": { run: () => seek(0), enabled: hasDuration },
  "go-end": { run: () => seek(sessionDuration(session().tracks)), enabled: hasDuration },
} satisfies Record<string, Command>;

export type CommandId = keyof typeof COMMANDS;

/**
 * Loops the selection, or else the section (or in beat mode the bar) the
 * playhead is in.
 */
function loopHere(): boolean {
  const { selection } = useEditing.getState();
  const track = selection && session().tracks.find((t) => t.clip.id === selection.clipId);
  if (selection && track && selection.end > selection.start) {
    setLoop({ start: track.offset + selection.start, end: track.offset + selection.end });
    return true;
  }
  const { mode, beat } = useBeat.getState();
  const region = loopAround(
    playhead.get(),
    session().markers,
    sessionDuration(session().tracks),
    mode === "beat" ? beat : undefined,
  );
  if (!region) return false;
  setLoop(region);
  return true;
}

/** While a question is open, nothing else should touch the session. */
export function blockedByPrompt(): boolean {
  return recoveryPromptOpen() || useDialogs.getState().closePrompt;
}

// The same command can arrive twice for one key press: as a native menu
// shortcut and as the page's own key event. Which of them fires, or whether
// both do, varies by platform, so whichever comes second within a moment of
// the first, from the other route, is dropped.
const SAME_PRESS_MS = 250;
let lastRun: { id: CommandId; via: "keys" | "menu"; at: number } | null = null;

/**
 * Runs a command, unless the other route just ran it for the same key press.
 * Returns what the command returned, or true if it was skipped as a repeat.
 */
export function runCommand(id: CommandId, via: "keys" | "menu"): boolean | void {
  const now = performance.now();
  if (lastRun && lastRun.id === id && lastRun.via !== via && now - lastRun.at < SAME_PRESS_MS) return true;
  lastRun = { id, via, at: now };
  return (COMMANDS[id] as Command).run();
}
