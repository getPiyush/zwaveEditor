import { create } from "zustand";

import type { RecoveryInfo } from "../lib/api";

/** Which dialogs, panels and prompts are open, and short messages for the user. */
interface DialogsState {
  addTrack: boolean;
  export: boolean;
  recording: boolean;
  repeat: boolean;
  adjustWave: boolean;
  makeStem: boolean;
  confirmCloseAll: boolean;
  /** The close prompt: shown when the window is asked to close with work unsaved. */
  closePrompt: boolean;
  /** The menu's Record and Zoom items open these control panels under the header. */
  transportPanel: boolean;
  zoomPanel: boolean;
  tunes: boolean;
  projectDialog: "save" | "open" | null;
  /** The save dialog was opened by the close prompt, so a save also closes the app. */
  closeAfterSave: boolean;
  /** The track waiting on the delete confirmation. */
  removingClipId: number | null;
  /**
   * An autosave from a run that ended with unsaved work. "checking" until the
   * backend answers; autosaving waits until the user has decided about it.
   */
  recovery: RecoveryInfo | "checking" | null;
  /** A short message in the status bar, such as "Saved". */
  notice: string | null;
  saveError: string | null;
}

export type DialogFlag = {
  [K in keyof DialogsState]: DialogsState[K] extends boolean ? K : never;
}[keyof DialogsState];

export const useDialogs = create<DialogsState>(() => ({
  addTrack: false,
  export: false,
  recording: false,
  repeat: false,
  adjustWave: false,
  makeStem: false,
  confirmCloseAll: false,
  closePrompt: false,
  transportPanel: false,
  zoomPanel: false,
  tunes: false,
  projectDialog: null,
  closeAfterSave: false,
  removingClipId: null,
  recovery: "checking",
  notice: null,
  saveError: null,
}));

export function show(flag: DialogFlag, open = true) {
  useDialogs.setState({ [flag]: open });
}

export function hide(flag: DialogFlag) {
  show(flag, false);
}

export function toggle(flag: DialogFlag) {
  show(flag, !useDialogs.getState()[flag]);
}

export function setProjectDialog(projectDialog: "save" | "open" | null) {
  useDialogs.setState(projectDialog === null ? { projectDialog, closeAfterSave: false } : { projectDialog });
}

export function setRemovingClipId(removingClipId: number | null) {
  useDialogs.setState({ removingClipId });
}

/** Whether the restore prompt is waiting on an answer. */
export function recoveryPromptOpen(): boolean {
  const { recovery } = useDialogs.getState();
  return recovery !== null && recovery !== "checking";
}

let noticeTimer = 0;

/** Shows a short message in the status bar for a moment. */
export function notify(notice: string) {
  window.clearTimeout(noticeTimer);
  useDialogs.setState({ notice });
  noticeTimer = window.setTimeout(() => useDialogs.setState({ notice: null }), 2500);
}

export function setSaveError(saveError: string | null) {
  useDialogs.setState({ saveError });
}
