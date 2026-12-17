import { useEffect, useRef } from "react";

import { autosaveSession, clearRecovery } from "./api";
import type { Marker, SavedPattern, Stem, Track } from "../types";

/** How often unsaved work is written to the recovery folder, at most. */
export const AUTOSAVE_MS = 15_000;

interface Options {
  tracks: Track[];
  patterns: SavedPattern[];
  stems: Stem[];
  markers: Marker[];
  projectName: string | null;
  /** Changes whenever anything a project records changes. */
  snapshot: string;
  hasUnsavedWork: boolean;
  /**
   * Off while the launch prompt about an earlier autosave is open, so it isn't
   * overwritten before the user decides; and inside a stem, where the tracks
   * on screen are not the session's.
   */
  enabled: boolean;
}

/**
 * Keeps a recovery copy of unsaved work. Every `AUTOSAVE_MS` it writes the
 * session if it changed since the last write; once nothing is unsaved (it was
 * saved, or emptied) the copy is thrown away.
 */
export function useAutosave(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  // The snapshot last written, and whether a copy is on disk from this run.
  const written = useRef<{ snapshot: string | null; onDisk: boolean }>({
    snapshot: null,
    onDisk: false,
  });
  const busy = useRef(false);

  const { enabled, hasUnsavedWork } = options;

  // Saved or emptied: the recovery copy has nothing left to protect.
  useEffect(() => {
    if (!enabled || hasUnsavedWork || !written.current.onDisk) return;
    written.current = { snapshot: null, onDisk: false };
    void clearRecovery().catch(() => {});
  }, [enabled, hasUnsavedWork]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(async () => {
      const { tracks, patterns, stems, markers, projectName, snapshot, hasUnsavedWork } = latest.current;
      if (busy.current || !hasUnsavedWork || snapshot === written.current.snapshot) return;
      busy.current = true;
      try {
        await autosaveSession(projectName, tracks, patterns, stems, markers);
        // Saved in the meantime? Then the copy just written is already stale.
        if (latest.current.hasUnsavedWork) {
          written.current = { snapshot, onDisk: true };
        } else {
          written.current = { snapshot: null, onDisk: false };
          await clearRecovery();
        }
      } catch (err) {
        // Not inside Tauri, or the disk said no; try again next time round.
        console.warn("autosave failed", err);
      } finally {
        busy.current = false;
      }
    }, AUTOSAVE_MS);
    return () => window.clearInterval(timer);
  }, [enabled]);
}
