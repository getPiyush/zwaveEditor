import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import { takeStartupFiles } from "../lib/api";
import { isRunningInTauri } from "../lib/tauri";
import { useAutosave } from "../lib/useAutosave";
import { syncMasterBus } from "./beat";
import { useDialogs } from "./dialogs";
import { pruneEditing } from "./editing";
import { connectNativeMenu } from "./nativeMenu";
import { listenForJobProgress } from "./jobs";
import { collectClips } from "./history";
import { checkForRecovery, guardWindowClose, loadWorkspace } from "./project";
import {
  openPaths,
  savedStems,
  snapshotOf,
  syncMix,
  useHasUnsavedWork,
  useInsideStem,
  useSession,
} from "./session";
import { dismissSource, toast } from "./toasts";
import { startTransport } from "./transport";
import { followPlayheadWhilePlaying, refitOnGrowth } from "./view";

/**
 * Starts everything the stores need while the app runs: the engine kept in
 * step with them, the stores kept in step with each other, autosave, and the
 * window's file drops and close requests. Mount once, beside the screen: it
 * renders nothing, and re-renders on every session change (for autosave)
 * without taking the screen with it.
 */
export function AppServices(): null {
  useAppSetup();
  return null;
}

function useAppSetup() {
  useEffect(() => {
    const cleanups = [
      startTransport(),
      syncMix(),
      syncMasterBus(),
      refitOnGrowth(),
      followPlayheadWhilePlaying(),
      pruneEditing(),
      collectClips(),
      checkForRecovery(),
      loadWorkspace(),
      guardWindowClose(),
      listenForFileDrops(),
      showErrorsAsToasts(),
      connectNativeMenu(),
      listenForJobProgress(),
    ];
    return () => cleanups.forEach((cleanup) => cleanup());
  }, []);

  // Files passed on the command line, or via "Open With". Taken once by the
  // backend, so a second call (StrictMode) gets none.
  useEffect(() => {
    takeStartupFiles()
      .then((paths) => {
        if (paths.length > 0) void openPaths(paths);
      })
      .catch(() => {
        /* Not running inside Tauri. */
      });
  }, []);

  useSessionAutosave();
}

/** Keeps a recovery copy of unsaved work; see `useAutosave`. */
function useSessionAutosave() {
  const session = useSession();
  const snapshot = useSession(snapshotOf);
  const hasUnsavedWork = useHasUnsavedWork();
  const insideStem = useInsideStem();
  const recovery = useDialogs((s) => s.recovery);
  useAutosave({
    tracks: session.tracks,
    patterns: session.patterns,
    stems: savedStems(session),
    markers: session.markers,
    projectName: session.projectName,
    snapshot,
    hasUnsavedWork,
    enabled: recovery === null && !insideStem,
  });
}

/**
 * The session's and the save dialog's errors show as toasts. An action that
 * succeeds clears its error, which takes the toast back too. Returns a cleanup.
 */
function showErrorsAsToasts(): () => void {
  const mirror = (source: string, error: string | null, previous: string | null) => {
    if (error === previous) return;
    if (error) toast(error, { kind: "error", source });
    else dismissSource(source);
  };
  const stopSession = useSession.subscribe((s, prev) => mirror("session", s.error, prev.error));
  const stopDialogs = useDialogs.subscribe((s, prev) => mirror("save", s.saveError, prev.saveError));
  return () => {
    stopSession();
    stopDialogs();
  };
}

/**
 * Native drag and drop: the webview reports real file paths, which the HTML
 * drag events cannot. Returns a cleanup.
 */
function listenForFileDrops(): () => void {
  // Outside Tauri there is no webview to listen to, and getCurrentWebview() throws.
  if (!isRunningInTauri()) return () => {};
  let unlisten: (() => void) | undefined;
  let stopped = false;
  getCurrentWebview()
    .onDragDropEvent((event) => {
      if (event.payload.type === "over") {
        useSession.setState({ isDragging: true });
      } else if (event.payload.type === "drop") {
        useSession.setState({ isDragging: false });
        void openPaths(event.payload.paths);
      } else {
        useSession.setState({ isDragging: false });
      }
    })
    .then((fn) => {
      if (stopped) fn();
      else unlisten = fn;
    })
    .catch(() => {
      /* Not running inside Tauri; "Add files…" still works. */
    });
  return () => {
    stopped = true;
    unlisten?.();
  };
}
