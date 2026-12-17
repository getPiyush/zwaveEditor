import { create } from "zustand";

import {
  clearRecovery,
  closeWindow,
  getWorkspace,
  setWorkspace,
  onWindowClose,
  openRecovery,
  recoveryInfo,
  saveProject,
  type RecoveryInfo,
} from "../lib/api";
import type { ImportedBeats, OpenedProject, WorkspaceInfo } from "../types";
import { patternDraftOpen } from "./beat";
import { isCancelled, runJob } from "./jobs";
import { notify, setProjectDialog, setSaveError, show, useDialogs } from "./dialogs";
import { resetEditing, toastWithUndo } from "./editing";
import {
  canSave,
  closeAll,
  hasUnsavedWork,
  markSaved,
  replaceSession,
  savedStems,
  sessionSnapshot,
  setProjectName,
  snapshotOf,
  useSession,
} from "./session";

/**
 * Saving, opening and closing: what spans the session, the dialogs and the
 * selection at once.
 */

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** ⌘S: saves over the project this session belongs to, or asks for a name the first time. */
export async function quickSave() {
  const session = useSession.getState();
  if (session.stemTrail.length > 0) {
    notify("Go back to the session to save");
    return;
  }
  if (!canSave(session)) return;
  const { projectName } = session;
  if (projectName === null) {
    setProjectDialog("save");
    return;
  }
  const saving = snapshotOf(session);
  try {
    await runJob(`Saving ${projectName}`, (job) =>
      saveProject(projectName, session.tracks, session.patterns, savedStems(session), session.markers, job),
    );
    markSaved(projectName, saving);
    setSaveError(null);
    notify(`Saved "${projectName}"`);
  } catch (err) {
    if (!isCancelled(err)) setSaveError(message(err));
  }
}

/** ⌘⇧S. */
export function saveAs() {
  if (canSave(useSession.getState())) setProjectDialog("save");
}

/** ⌘O. */
export function openProjectDialog() {
  if (useSession.getState().stemTrail.length === 0) setProjectDialog("open");
}

/** The save dialog saved the session as `name`. */
export function savedAs(name: string, snapshot: string) {
  markSaved(name, snapshot);
  if (useDialogs.getState().closeAfterSave) void closeWindow();
}

/** The open dialog opened a project from the workspace. */
export function openedProject(name: string, opened: OpenedProject) {
  replaceSession(opened);
  markSaved(name, sessionSnapshot(opened.tracks, opened.patterns, opened.stems ?? [], opened.markers ?? []));
  resetEditing();
}

/** A beats file was imported: named after the file, but not saved in the workspace until it is. */
export function importedBeats(beats: ImportedBeats) {
  replaceSession(beats);
  setProjectName(beats.name || null);
  resetEditing();
}

/** Closes every track and pattern at once, with Undo on the toast rather than a prompt first. */
export function closeEverything() {
  const { tracks, patterns } = useSession.getState();
  if (tracks.length === 0 && patterns.length === 0) return;
  closeAll();
  const what = [
    tracks.length > 0 && `${tracks.length} track${tracks.length === 1 ? "" : "s"}`,
    patterns.length > 0 && `${patterns.length} pattern${patterns.length === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" and ");
  toastWithUndo(`Closed ${what}`);
}

/** Asks the backend for an autosave left by an earlier run. */
export function checkForRecovery(): () => void {
  let active = true;
  recoveryInfo()
    .then((info) => {
      if (active) useDialogs.setState({ recovery: info });
    })
    .catch(() => {
      // Not inside Tauri: nothing to restore.
      if (active) useDialogs.setState({ recovery: null });
    });
  return () => {
    active = false;
  };
}

export async function restoreRecovery(info: RecoveryInfo) {
  try {
    replaceSession(await openRecovery());
    setProjectName(info.projectName);
    // Restored work is still unsaved: savedSnapshot stays as it is.
    resetEditing();
  } catch (err) {
    setSaveError(`Could not restore the autosave: ${message(err)}`);
  }
  useDialogs.setState({ recovery: null });
}

export function discardRecovery() {
  useDialogs.setState({ recovery: null });
  void clearRecovery().catch(() => {});
}

/** Closes without saving. The user chose to lose this work, so it isn't offered back next launch. */
export function closeWithoutSaving() {
  void clearRecovery()
    .catch(() => {})
    .finally(() => void closeWindow());
}

/** The close prompt's main button: save first if there is anything to save, else close. */
export function confirmClose() {
  const session = useSession.getState();
  useDialogs.setState({ closePrompt: false });
  if (hasUnsavedWork(session) && session.stemTrail.length === 0) {
    useDialogs.setState({ closeAfterSave: true, projectDialog: "save" });
  } else {
    void closeWindow();
  }
}

/** Asks before the window closes on unsaved work or an unfinished pattern. Returns a cleanup. */
export function guardWindowClose(): () => void {
  return onWindowClose(() => {
    if (!hasUnsavedWork(useSession.getState()) && !patternDraftOpen()) return true;
    show("closePrompt");
    return false;
  });
}

/** The workspace folder: where tunes, projects and the autosave live. */
export const useWorkspace = create<{ workspace: WorkspaceInfo | null }>(() => ({ workspace: null }));

export function loadWorkspace(): () => void {
  let active = true;
  getWorkspace()
    .then((workspace) => {
      if (active) useWorkspace.setState({ workspace });
    })
    .catch(() => {
      /* Not running inside Tauri. */
    });
  return () => {
    active = false;
  };
}

export async function changeWorkspace(path: string | null) {
  useWorkspace.setState({ workspace: await setWorkspace(path) });
}
