import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  clearRecovery,
  closeWindow,
  getWorkspace,
  onWindowClose,
  openRecovery,
  recoveryInfo,
  repeatRange,
  saveProject,
  setWorkspace,
  stopRecording,
  transportPause,
  transportPlay,
  transportSeek,
  type RecoveryInfo,
} from "../lib/api";
import { gridSeconds } from "../lib/beat";
import { formatTime } from "../lib/format";
import { nextStemName, stemsUsedBy } from "../lib/stem";
import { isRunningInTauri } from "../lib/tauri";
import { usePlayhead, type Playhead } from "../lib/playhead";
import { useAutosave } from "../lib/useAutosave";
import { useTransport } from "../lib/useTransport";
import { clampView, trackEnd, xToTime, zoomView } from "../lib/waveform";
import type {
  AppMode,
  BeatSettings,
  ClipInfo,
  NewTrackSource,
  OpenedProject,
  ProjectItem,
  SavedPattern,
  Selection,
  Stem,
  Track,
  TuneDrop,
  TuneInfo,
  ViewRange,
  WorkspaceInfo,
} from "../types";
import { AddTrackDialog } from "./AddTrackDialog";
import { BeatBar } from "./BeatBar";
import { ExportDialog } from "./ExportDialog";
import { ModeSwitch } from "./ModeSwitch";
import { AdjustWaveDialog } from "./AdjustWaveDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { EmptySession } from "./EmptySession";
import { ProjectDialog } from "./ProjectDialog";
import { RecordingDialog } from "./RecordingDialog";
import { RepeatDialog } from "./RepeatDialog";
import { SessionMinimap } from "./SessionMinimap";
import { StemDialog } from "./StemDialog";
import { Timeline } from "./Timeline";
import { SessionMenu } from "./SessionMenu";
import { PlayheadText } from "./PlayheadText";
import { PauseIcon, PlayIcon, StopIcon, TransportBar } from "./TransportBar";
import { TunesPanel } from "./TunesPanel";

interface Props {
  tracks: Track[];
  patterns: SavedPattern[];
  /** The pattern editor is open, holding a grid that isn't in the session yet. */
  patternDraftOpen: boolean;
  onAddFiles: () => void;
  onOpenPaths: (paths: string[]) => void;
  onInsertFile: (clipId: number, path: string, atEnd: boolean) => Promise<boolean>;
  onProjectOpened: (project: OpenedProject) => void;
  onTrackChange: (clipId: number, changes: Partial<Track>) => void;
  onTrackRemove: (clipId: number) => void;
  onTrackReorder: (from: number, slot: number) => void;
  onCloseAll: () => void;
  onEditSelection: (kind: "delete" | "crop", selection: Selection) => Promise<boolean>;
  onCopySelection: (selection: Selection) => Promise<number | null>;
  onPaste: (target: Selection, silence: number) => Promise<boolean>;
  onUndoTrack: (clipId: number) => Promise<boolean>;
  onRenameTrack: (clipId: number, name: string) => void;
  onRecordingComplete: (clip: ClipInfo) => void;
  /** Adds a track starting at `offset`. Returns its clip id, or null if it failed. */
  onNewTrack: (source: NewTrackSource, offset: number) => Promise<number | null>;
  /** Adds a track or beat from another saved project. Returns its clip id, or null. */
  onAddFromProject: (item: ProjectItem) => Promise<number | null>;
  isDragging: boolean;
  isImporting: boolean;
  importingName: string | null;
  error: string | null;
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  /** Present in beat mode only. Everything beat-specific keys off it. */
  beat?: BeatSettings;
  onBeatChange: (changes: Partial<BeatSettings>) => void;
  onNewPattern: () => void;
  onEditPattern: (clipId: number) => void;
  onOpenPattern: (id: string) => void;
  /** Opens the beat generator with an audio track as the vocal. */
  onGenerateBeat: (clipId: number) => void;
  /** Every stem in the session. */
  stems: Stem[];
  /** Names of the stems opened, outermost first; empty at the session's top level. */
  stemTrail: string[];
  /** A stem is being mixed down. */
  mixingStem: boolean;
  /** Mixes tracks into one stem track. Returns its clip id, or null if it failed. */
  onMakeStem: (clipIds: number[], name: string) => Promise<number | null>;
  onOpenStem: (clipId: number) => void;
  /** Goes back up to `depth` stems deep; 0 is the session. */
  onLeaveStem: (depth: number) => void;
}

/**
 * Where on a track, in clip time, a paste at the playhead lands. With blank
 * filler on it may lie past the clip's end; the gap is then filled with silence.
 */
function pastePoint(track: Track, playhead: number, filler: boolean): number {
  const at = Math.max(playhead - track.offset, 0);
  return filler ? at : Math.min(at, track.clip.durationSecs);
}

/**
 * The paste-at-playhead readout in the edit bar. It follows the playhead, so
 * it subscribes on its own rather than re-rendering the whole screen.
 */
function PastePointText({
  playhead,
  track,
  filler,
  fillerGap,
}: {
  playhead: Playhead;
  track: Track;
  filler: boolean;
  fillerGap: number;
}) {
  const at = pastePoint(track, usePlayhead(playhead), filler);
  // Silence a paste at the playhead would lay down ahead of the clipboard.
  const silence = fillerGap + Math.max(at - track.clip.durationSecs, 0);
  return (
    <>
      {formatTime(at)}
      {silence > 0 && (
        <span className="editbar__length">(after {formatTime(silence)} of silence)</span>
      )}
    </>
  );
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** A shortcut as this platform writes it: ⌘⇧S on a Mac, Ctrl+Shift+S elsewhere. */
function shortcut(key: string, shift = false): string {
  return IS_MAC ? `⌘${shift ? "⇧" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
}

/** When an autosave was made, in words. */
function describeSavedAt(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** Everything a saved project records, to tell whether the session has moved on from it. */
function sessionSnapshot(tracks: Track[], patterns: SavedPattern[], stems: Stem[]): string {
  const staged = (list: Track[]) =>
    list.map((track) => [
      track.clip.id,
      track.clip.version,
      track.clip.name,
      track.gain,
      track.muted,
      track.soloed,
      track.inMaster,
      track.offset,
      track.patternId,
      track.fx,
      track.stemId,
    ]);
  return JSON.stringify([
    staged(tracks),
    patterns,
    stemsUsedBy(tracks, stems).map((stem) => [stem.id, staged(stem.tracks)]),
  ]);
}

const EMPTY_SESSION = sessionSnapshot([], [], []);

export function SessionScreen({
  tracks,
  patterns,
  patternDraftOpen,
  onAddFiles,
  onOpenPaths,
  onInsertFile,
  onProjectOpened,
  onTrackChange,
  onTrackRemove,
  onTrackReorder,
  onCloseAll,
  onEditSelection,
  onCopySelection,
  onPaste,
  onUndoTrack,
  onRenameTrack,
  onRecordingComplete,
  onNewTrack,
  onAddFromProject,
  isDragging,
  isImporting,
  importingName,
  error,
  mode,
  onModeChange,
  beat,
  onBeatChange,
  onNewPattern,
  onEditPattern,
  onGenerateBeat,
  onOpenPattern,
  stems,
  stemTrail,
  mixingStem,
  onMakeStem,
  onOpenStem,
  onLeaveStem,
}: Props) {
  const insideStem = stemTrail.length > 0;
  const [showMakeStem, setShowMakeStem] = useState(false);
  const { state, playhead, anticipate } = useTransport();
  const [view, setView] = useState<ViewRange>({ start: 0, end: 1 });
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [followPlayhead, setFollowPlayhead] = useState(true);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [lastEdited, setLastEdited] = useState<number | null>(null);
  // The track last clicked; paste lands here when nothing is selected.
  const [activeClipId, setActiveClipId] = useState<number | null>(null);
  // Arrow-key selection: the fixed end (where the user clicked) and the end
  // the arrows move, in clip time. Cleared whenever the timeline is clicked.
  const arrowSelectRef = useRef<{ clipId: number; anchor: number; edge: number } | null>(null);
  // Length of what is on the clipboard, in seconds, or null if nothing is.
  const [clipboard, setClipboard] = useState<number | null>(null);
  // Blank filler: lets a paste land past a track's end, padding the gap with
  // silence, plus an optional extra gap of silence ahead of every paste.
  const [filler, setFiller] = useState(false);
  const [fillerGapDraft, setFillerGapDraft] = useState("0");
  const fillerGap = filler ? Math.max(Number(fillerGapDraft) || 0, 0) : 0;
  const [showExport, setShowExport] = useState(false);
  const [showRecording, setShowRecording] = useState(false);
  // The menu's Record and Zoom items open these control panels under the header.
  const [showTransport, setShowTransport] = useState(false);
  const [showZoom, setShowZoom] = useState(false);
  const [showRepeat, setShowRepeat] = useState(false);
  const [showAddTrack, setShowAddTrack] = useState(false);
  const [showAdjustWave, setShowAdjustWave] = useState(false);
  const [showConfirmCloseAll, setShowConfirmCloseAll] = useState(false);
  // The track waiting on the delete confirmation.
  const [removingClipId, setRemovingClipId] = useState<number | null>(null);
  const removingTrack = tracks.find((track) => track.clip.id === removingClipId);
  const [showTunes, setShowTunes] = useState(false);
  const [projectDialog, setProjectDialog] = useState<"save" | "open" | null>(null);
  // The project this session was last saved as or opened from.
  const [projectName, setProjectName] = useState<string | null>(null);

  // What was last saved or opened, against which the session counts as unsaved.
  const [savedSnapshot, setSavedSnapshot] = useState(EMPTY_SESSION);
  const snapshot = useMemo(
    () => sessionSnapshot(tracks, patterns, stems),
    [tracks, patterns, stems],
  );
  // Inside a stem the snapshot is of the stem's tracks, so it says nothing
  // about the session; count it as unsaved until back at the top.
  const hasUnsavedWork = insideStem || (snapshot !== EMPTY_SESSION && snapshot !== savedSnapshot);
  const [showClosePrompt, setShowClosePrompt] = useState(false);
  // An autosave from a run that ended with unsaved work. "checking" until the
  // backend answers; autosaving waits until the user has decided about it.
  const [recovery, setRecovery] = useState<RecoveryInfo | "checking" | null>("checking");
  // A short message in the status bar, such as "Saved".
  const [notice, setNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // The save dialog was opened by the close prompt, so a save also closes the app.
  const [closeAfterSave, setCloseAfterSave] = useState(false);

  const mustAskBeforeClosing = useRef(false);
  mustAskBeforeClosing.current = hasUnsavedWork || patternDraftOpen;
  useEffect(
    () =>
      onWindowClose(() => {
        if (!mustAskBeforeClosing.current) return true;
        setShowClosePrompt(true);
        return false;
      }),
    [],
  );
  useEffect(() => {
    let active = true;
    recoveryInfo()
      .then((info) => {
        if (active) setRecovery(info);
      })
      .catch(() => {
        // Not inside Tauri: nothing to restore.
        if (active) setRecovery(null);
      });
    return () => {
      active = false;
    };
  }, []);

  useAutosave({
    tracks,
    patterns,
    stems: stemsUsedBy(tracks, stems),
    projectName,
    snapshot,
    hasUnsavedWork,
    enabled: recovery === null && !insideStem,
  });

  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(() => setNotice(null), 2500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const restoreRecovery = useCallback(async (info: RecoveryInfo) => {
    try {
      const opened = await openRecovery();
      onProjectOpened(opened);
      setProjectName(info.projectName);
      // Restored work is still unsaved: savedSnapshot stays as it is.
      setSelection(null);
      setLastEdited(null);
      setRecovery(null);
    } catch (err) {
      setSaveError(`Could not restore the autosave: ${err instanceof Error ? err.message : String(err)}`);
      setRecovery(null);
    }
  }, [onProjectOpened]);

  const discardRecovery = useCallback(() => {
    setRecovery(null);
    void clearRecovery().catch(() => {});
  }, []);

  const canSave = !insideStem && (tracks.length > 0 || patterns.length > 0);

  // ⌘S: save over the project this session belongs to, or ask for a name the
  // first time.
  const quickSave = useCallback(async () => {
    if (insideStem) {
      setNotice("Go back to the session to save");
      return;
    }
    if (!canSave) return;
    if (projectName === null) {
      setProjectDialog("save");
      return;
    }
    const saving = snapshot;
    try {
      await saveProject(projectName, tracks, patterns, stemsUsedBy(tracks, stems));
      setSavedSnapshot(saving);
      setSaveError(null);
      setNotice(`Saved "${projectName}"`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  }, [insideStem, canSave, projectName, snapshot, tracks, patterns, stems]);

  const [workspace, setWorkspaceInfo] = useState<WorkspaceInfo | null>(null);
  // Where the tune being dragged out of the panel would land right now.
  const [tuneDrop, setTuneDrop] = useState<TuneDrop | null>(null);

  // The session runs until its last track ends.
  const duration = useMemo(
    () => tracks.reduce((longest, track) => Math.max(longest, trackEnd(track)), 0),
    [tracks],
  );

  const selectedTrack = selection
    ? tracks.find((track) => track.clip.id === selection.clipId)
    : undefined;
  const activeTrack = tracks.find((track) => track.clip.id === activeClipId);


  // Refit when the session grows, but only for someone who was already looking
  // at the whole thing — a zoomed-in view should stay where it is.
  const viewRef = useRef(view);
  viewRef.current = view;
  // The session length this view was last fitted to. Also makes the effect
  // idempotent, which it has to be: React invokes effects twice in dev.
  const fittedDuration = useRef<number | null>(null);

  useEffect(() => {
    if (fittedDuration.current === duration) return;
    const wasShowingEverything =
      fittedDuration.current === null || viewRef.current.end >= fittedDuration.current - 0.001;
    fittedDuration.current = duration;
    setView(
      wasShowingEverything
        ? { start: 0, end: Math.max(duration, 0.001) }
        : clampView(viewRef.current, duration),
    );
  }, [duration]);

  // A selection cannot outlive the track it belongs to, and neither can focus.
  useEffect(() => {
    if (selection && !tracks.some((track) => track.clip.id === selection.clipId)) {
      setSelection(null);
    }
    if (activeClipId !== null && !tracks.some((track) => track.clip.id === activeClipId)) {
      setActiveClipId(null);
    }
  }, [tracks, selection, activeClipId]);

  useEffect(() => {
    getWorkspace()
      .then(setWorkspaceInfo)
      .catch(() => {
        /* Not running inside Tauri. */
      });
  }, []);

  const changeWorkspace = useCallback(async (path: string | null) => {
    setWorkspaceInfo(await setWorkspace(path));
  }, []);

  // A tune let go over a track joins it, on whichever side of the track's
  // middle it was dropped; anywhere else in the editor it becomes a new track.
  const resolveTuneDrop = useCallback(
    (clientX: number, clientY: number): TuneDrop | null => {
      const hit = document.elementFromPoint(clientX, clientY);
      if (!hit || hit.closest(".tunes-panel")) return null;

      const row = hit.closest<HTMLElement>("[data-clip-id]");
      const track = row && tracks.find((t) => t.clip.id === Number(row.dataset.clipId));
      if (!row || !track) return { kind: "new" };

      const joined = { clipId: track.clip.id, trackName: track.clip.name };
      const lane = row.querySelector(".track__lane")?.getBoundingClientRect();
      // Over the header there is no position to read, so the tune goes on the end.
      if (!lane || clientX < lane.left) return { kind: "after", ...joined };
      const time = xToTime(clientX - lane.left, view, lane.width);
      const middle = track.offset + track.clip.durationSecs / 2;
      return { kind: time < middle ? "before" : "after", ...joined };
    },
    [tracks, view],
  );

  const dropTune = useCallback(
    async (tune: TuneInfo, target: TuneDrop) => {
      if (target.kind === "new") {
        onOpenPaths([tune.path]);
      } else if (await onInsertFile(target.clipId, tune.path, target.kind === "after")) {
        setLastEdited(target.clipId);
        setActiveClipId(target.clipId);
        setSelection(null);
      }
    },
    [onOpenPaths, onInsertFile],
  );

  const changeView = useCallback(
    (next: ViewRange) => setView(clampView(next, duration)),
    [duration],
  );

  const zoomBy = useCallback(
    (factor: number) => setView((current) => zoomView(current, factor, 0.5, duration)),
    [duration],
  );

  const fitAll = useCallback(
    () => setView({ start: 0, end: Math.max(duration, 0.001) }),
    [duration],
  );

  const seek = useCallback(
    (seconds: number) => {
      const clamped = Math.min(Math.max(seconds, 0), duration);
      anticipate(clamped);
      void transportSeek(clamped);
    },
    [anticipate, duration],
  );

  const togglePlay = useCallback(() => {
    if (state.playing) {
      void transportPause();
      return;
    }
    setFollowPlayhead(true);
    // Playing with a range selected plays just that range, from its top.
    if (selection && selectedTrack && selection.end > selection.start) {
      seek(selectedTrack.offset + selection.start);
      void transportPlay(selectedTrack.offset + selection.end);
      return;
    }
    void transportPlay();
  }, [state.playing, selection, selectedTrack, seek]);

  const stop = useCallback(() => {
    void transportPause();
    seek(0);
  }, [seek]);

  const applyEdit = useCallback(
    async (kind: "delete" | "crop") => {
      if (!selection) return;
      const target = selection;
      const offset = selectedTrack?.offset ?? 0;
      if (await onEditSelection(kind, target)) {
        setLastEdited(target.clipId);
        setSelection(null);
        if (kind === "crop") seek(offset);
      }
    },
    [selection, selectedTrack, onEditSelection, seek],
  );

  const copy = useCallback(
    async (cut: boolean) => {
      if (!selection) return;
      const length = await onCopySelection(selection);
      if (length === null) return;
      setClipboard(length);
      if (cut) await applyEdit("delete");
    },
    [selection, onCopySelection, applyEdit],
  );

  // Pastes over the selection, or inserts at the playhead on the active track.
  // Either way the playhead ends up just after the pasted audio, so pasting
  // again lays down the next copy.
  const paste = useCallback(async () => {
    if (clipboard === null) return;
    let target: Selection;
    let offset: number;
    let silence = fillerGap;
    if (selection && selectedTrack) {
      target = selection;
      offset = selectedTrack.offset;
    } else if (activeTrack) {
      const aimed = pastePoint(activeTrack, playhead.get(), filler);
      const at = Math.min(aimed, activeTrack.clip.durationSecs);
      target = { clipId: activeTrack.clip.id, start: at, end: at };
      offset = activeTrack.offset;
      silence += aimed - at;
    } else {
      return;
    }

    if (await onPaste(target, silence)) {
      setLastEdited(target.clipId);
      setActiveClipId(target.clipId);
      setSelection(null);
      // Not `seek`: the session may have just grown past the duration it clamps to.
      const after = offset + target.start + silence + clipboard;
      anticipate(after);
      void transportSeek(after);
    }
  }, [clipboard, selection, selectedTrack, activeTrack, onPaste, anticipate, filler, fillerGap, playhead]);

  const undo = useCallback(
    async (clipId: number) => {
      if (await onUndoTrack(clipId)) setSelection(null);
    },
    [onUndoTrack],
  );

  const handleRecordingComplete = useCallback(
    (clipInfo: ClipInfo) => {
      onRecordingComplete(clipInfo);
      setSelection(null);
    },
    [onRecordingComplete],
  );

  // A new track becomes the active one, so a paste at the playhead lands on it.
  const addTrack = useCallback(
    async (source: NewTrackSource) => {
      const offset = source.kind === "clipboard" ? playhead.get() : 0;
      const clipId = await onNewTrack(source, offset);
      if (clipId === null) return;
      setActiveClipId(clipId);
      setSelection(null);
    },
    [onNewTrack, playhead],
  );

  const addFromProject = useCallback(
    async (item: ProjectItem) => {
      const clipId = await onAddFromProject(item);
      if (clipId === null) return;
      setActiveClipId(clipId);
      setSelection(null);
    },
    [onAddFromProject],
  );

  const handleRepeat = useCallback(
    async (count: number) => {
      if (!selection) return;
      try {
        const updated = await repeatRange(selection.clipId, selection.start, selection.end, count);
        onTrackChange(selection.clipId, { clip: updated });
        setSelection(null);
      } catch (err) {
        // Error will be shown via parent's error handling
      }
    },
    [selection, onTrackChange],
  );

  // ←/→ grow or shrink a selection from the point last clicked on a track:
  // one grid step in beat mode with snapping on, else 1% of the visible span.
  // Shift moves ten times as far.
  const arrowSelect = useCallback(
    (direction: -1 | 1, big: boolean) => {
      const track = selectedTrack ?? activeTrack;
      if (!track) return;
      const length = track.clip.durationSecs;
      const clamp = (t: number) => Math.min(Math.max(t, 0), length);

      let state = arrowSelectRef.current;
      const continuing =
        state !== null &&
        state.clipId === track.clip.id &&
        (selection
          ? selection.clipId === state.clipId &&
            Math.abs(selection.start - Math.min(state.anchor, state.edge)) < 1e-9 &&
            Math.abs(selection.end - Math.max(state.anchor, state.edge)) < 1e-9
          : state.anchor === state.edge);
      if (!continuing) {
        // A dragged selection is extended from its end; otherwise start at the playhead.
        state = selection
          ? { clipId: track.clip.id, anchor: selection.start, edge: selection.end }
          : (() => {
              const at = clamp(playhead.get() - track.offset);
              return { clipId: track.clip.id, anchor: at, edge: at };
            })();
      }

      const grid = beat ? gridSeconds(beat.snap, beat.bpm) : null;
      const step = (grid ?? (view.end - view.start) / 100) * (big ? 10 : 1);
      const edge = clamp(state!.edge + direction * step);
      const next = { ...state!, edge };
      arrowSelectRef.current = next;
      const start = Math.min(next.anchor, edge);
      const end = Math.max(next.anchor, edge);
      setActiveClipId(track.clip.id);
      setSelection(end > start ? { clipId: track.clip.id, start, end } : null);
    },
    [selectedTrack, activeTrack, selection, playhead, beat, view],
  );

  // Keep the playhead on screen while playing, unless the user has scrolled away.
  // Subscribes to the playhead instead of re-rendering on it; only a page turn
  // sets state.
  useEffect(() => {
    if (!state.playing || !followPlayhead) return;
    const follow = () => {
      const position = playhead.get();
      const current = viewRef.current;
      if (position >= current.start && position <= current.end) return;
      const span = current.end - current.start;
      const next = clampView({ start: position, end: position + span }, duration);
      // Until the re-render lands, keep later frames from turning the page again.
      viewRef.current = next;
      setView(next);
    };
    follow();
    return playhead.subscribe(follow);
  }, [playhead, state.playing, followPlayhead, duration]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // While a question is open, nothing else should touch the session.
      if (recovery !== null && recovery !== "checking") return;
      if (showClosePrompt) {
        if (event.key === "Escape") setShowClosePrompt(false);
        return;
      }
      if (removingClipId !== null) {
        if (event.key === "Escape") setRemovingClipId(null);
        return;
      }
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) {
        return;
      }
      if (event.metaKey || event.ctrlKey) {
        const key = event.key.toLowerCase();
        if (key === "z") {
          if (lastEdited !== null) void undo(lastEdited);
        } else if ((key === "c" || key === "x") && selection) {
          void copy(key === "x");
        } else if (key === "v" && clipboard !== null && (selection || activeTrack)) {
          void paste();
        } else if (key === "r" && selection) {
          setShowRepeat(true);
        } else if (key === "s" && event.shiftKey) {
          if (canSave) setProjectDialog("save");
        } else if (key === "s") {
          void quickSave();
        } else if (key === "o") {
          if (!insideStem) setProjectDialog("open");
        } else if (key === "a" && (selectedTrack ?? activeTrack)) {
          // Select the whole of the track being worked on.
          const track = (selectedTrack ?? activeTrack)!;
          arrowSelectRef.current = null;
          setSelection({ clipId: track.clip.id, start: 0, end: track.clip.durationSecs });
        } else if (key === "e") {
          if (tracks.some((track) => track.inMaster)) setShowExport(true);
        } else {
          return;
        }
        event.preventDefault();
        return;
      }

      switch (event.key) {
        case " ":
          togglePlay();
          break;
        case "Backspace":
        case "Delete":
          void applyEdit("delete");
          break;
        case "Escape":
          setSelection(null);
          break;
        case "+":
        case "=":
          zoomBy(0.5);
          break;
        case "-":
        case "_":
          zoomBy(2);
          break;
        case "0":
          fitAll();
          break;
        case "ArrowLeft":
        case "ArrowRight":
          if (!selectedTrack && !activeTrack) return;
          arrowSelect(event.key === "ArrowLeft" ? -1 : 1, event.shiftKey);
          break;
        case "Home":
          seek(0);
          break;
        case "End":
          seek(duration);
          break;
        case "r":
        case "R":
          if (state.ready && !state.playing) setShowRecording(true);
          break;
        default:
          return;
      }
      event.preventDefault();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    togglePlay,
    zoomBy,
    fitAll,
    seek,
    duration,
    applyEdit,
    undo,
    lastEdited,
    copy,
    paste,
    selection,
    selectedTrack,
    arrowSelect,
    clipboard,
    activeTrack,
    state.playing,
    state.ready,
    removingClipId,
    showClosePrompt,
    recovery,
    canSave,
    quickSave,
    insideStem,
    tracks,
  ]);

  const inMasterCount = tracks.filter((track) => track.inMaster).length;


  const fillerControls = (
    <span className="editbar__filler">
      <label title="Paste past a track's end, filling the gap with silence">
        <input
          type="checkbox"
          checked={filler}
          onChange={(event) => setFiller(event.target.checked)}
        />
        Blank filler
      </label>
      {filler && (
        <label title="Extra silence to put just before the pasted audio">
          +
          <input
            type="number"
            min={0}
            step={0.1}
            value={fillerGapDraft}
            onChange={(event) => setFillerGapDraft(event.target.value)}
            aria-label="Silence before paste, in seconds"
          />
          s
        </label>
      )}
    </span>
  );

  return (
    <div className="session">
      <header className={`session__header${beat ? " session__header--beat" : ""}`}>
        <SessionMenu
          info={
            <>
              {!isRunningInTauri() && <strong className="session__title">zwaveEditor</strong>}
              <span className="session__meta">
                {projectName ? `${projectName} · ` : ""}
                {tracks.length} {tracks.length === 1 ? "track" : "tracks"} · {inMasterCount} in
                master · {formatTime(duration, 2)}
                {state.outputSampleRate > 0
                  ? ` · output ${(state.outputSampleRate / 1000).toFixed(1)} kHz`
                  : ""}
              </span>
            </>
          }
          groups={[
            [
              {
                label: isImporting ? "Importing…" : "Add track…",
                onSelect: () => setShowAddTrack(true),
                disabled: isImporting,
              },
              {
                label: "Open project…",
                shortcut: shortcut("O"),
                onSelect: () => setProjectDialog("open"),
                disabled: insideStem,
                title: insideStem ? "Go back to the session to open a project" : undefined,
              },
              {
                label: "Save",
                shortcut: shortcut("S"),
                onSelect: () => void quickSave(),
                disabled: !canSave,
                title: insideStem
                  ? "Go back to the session to save"
                  : projectName
                    ? `Save over "${projectName}"`
                    : undefined,
              },
              {
                label: "Save as…",
                shortcut: shortcut("S", true),
                onSelect: () => setProjectDialog("save"),
                disabled: !canSave,
                title: insideStem ? "Go back to the session to save" : undefined,
              },
              {
                label: "Export…",
                shortcut: shortcut("E"),
                onSelect: () => setShowExport(true),
                disabled: inMasterCount === 0,
              },
            ],
            [
              {
                label: "Record & transport",
                onSelect: () => setShowTransport((shown) => !shown),
                checked: showTransport,
                title: "Play, stop and record controls",
              },
              {
                label: "Zoom",
                onSelect: () => setShowZoom((shown) => !shown),
                checked: showZoom,
                title: "Zoom in, out, or fit the whole session",
              },
              {
                label: "Quick tunes",
                onSelect: () => setShowTunes((shown) => !shown),
                checked: showTunes,
              },
            ],
            [
              {
                label: "Close all",
                onSelect: () => setShowConfirmCloseAll(true),
                disabled: insideStem || (tracks.length === 0 && patterns.length === 0),
                title: insideStem ? "Go back to the session to close it" : undefined,
                isDangerous: true,
              },
            ],
          ]}
        />
        <span className="session__divider" aria-hidden="true" />
        <div className="transport__buttons session__transport">
          <button
            type="button"
            className="transport__play"
            onClick={togglePlay}
            disabled={!state.ready || duration <= 0}
            title={state.playing ? "Pause (space)" : "Play (space)"}
            aria-label={state.playing ? "Pause" : "Play"}
          >
            {state.playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button
            type="button"
            onClick={stop}
            disabled={!state.ready}
            title="Stop and return to the start"
            aria-label="Stop"
          >
            <StopIcon />
          </button>
        </div>
        <span className="session__divider" aria-hidden="true" />
        <div className="session__zoom" role="group" aria-label="Zoom">
          <button
            type="button"
            onClick={() => zoomBy(2)}
            disabled={duration <= 0}
            title="Zoom out (−)"
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            onClick={() => zoomBy(0.5)}
            disabled={duration <= 0}
            title="Zoom in (+)"
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            className="session__zoom-fit"
            onClick={fitAll}
            disabled={duration <= 0}
            title="Fit the whole session (0)"
          >
            Fit
          </button>
        </div>
        <span className="session__divider" aria-hidden="true" />
        <ModeSwitch mode={mode} onChange={onModeChange} />
        {beat && (
          <>
            <span className="session__divider" aria-hidden="true" />
            <BeatBar
              settings={beat}
              playhead={playhead}
              patterns={patterns}
              onChange={onBeatChange}
              onNewPattern={onNewPattern}
              onOpenPattern={onOpenPattern}
              onMakeStem={tracks.length > 0 && !mixingStem ? () => setShowMakeStem(true) : undefined}
            />
          </>
        )}
      </header>

      {insideStem && (
        <nav className="stembar" aria-label="Stems opened">
          <button
            type="button"
            className="stembar__back"
            onClick={() => onLeaveStem(stemTrail.length - 1)}
            disabled={mixingStem}
            title="Back up one level; the stem is mixed again if its tracks changed"
          >
            ← Back
          </button>
          <button
            type="button"
            className="stembar__crumb"
            onClick={() => onLeaveStem(0)}
            disabled={mixingStem}
          >
            Session
          </button>
          {stemTrail.map((name, index) => (
            <Fragment key={index}>
              <span className="stembar__sep" aria-hidden="true">
                ›
              </span>
              {index === stemTrail.length - 1 ? (
                <strong className="stembar__current">⧉ {name}</strong>
              ) : (
                <button
                  type="button"
                  className="stembar__crumb"
                  onClick={() => onLeaveStem(index + 1)}
                  disabled={mixingStem}
                >
                  {name}
                </button>
              )}
            </Fragment>
          ))}
          <span className="stembar__note">
            {mixingStem
              ? "Mixing the stem…"
              : tracks.length === 0
                ? "This stem is empty; going back removes it."
                : "Inside a stem: going back mixes your changes into it."}
          </span>
        </nav>
      )}

      {error && <p className="session__error">{error}</p>}
      {saveError && <p className="session__error">{saveError}</p>}

      <TransportBar
        state={state}
        playhead={playhead}
        duration={duration}
        onPlayPause={togglePlay}
        onStop={stop}
        onRecord={() => setShowRecording(true)}
        onZoomIn={() => zoomBy(0.5)}
        onZoomOut={() => zoomBy(2)}
        onFit={fitAll}
        showTransport={showTransport}
        showZoom={showZoom}
        onCloseTransport={() => setShowTransport(false)}
        onCloseZoom={() => setShowZoom(false)}
      />

      {/* With the transport panel closed, its errors still need somewhere to show. */}
      {state.error && !showTransport && <p className="session__error">{state.error}</p>}

      {selection && selectedTrack && (
        <div className="editbar">
          <span className="editbar__range">
            <strong>{selectedTrack.clip.name}</strong> {formatTime(selection.start)} –{" "}
            {formatTime(selection.end)}
            <span className="editbar__length">
              ({formatTime(selection.end - selection.start)})
            </span>
          </span>
          <div className="editbar__actions">
            <button type="button" onClick={() => void copy(false)}>
              Copy
            </button>
            <button type="button" onClick={() => void copy(true)}>
              Cut
            </button>
            {clipboard !== null && fillerControls}
            <button type="button" onClick={() => void paste()} disabled={clipboard === null}>
              Paste
            </button>
            <button type="button" onClick={() => void applyEdit("delete")}>
              Delete selection
            </button>
            <button type="button" onClick={() => void applyEdit("crop")}>
              Crop to selection
            </button>
            <button type="button" onClick={() => setShowRepeat(true)}>
              Repeat…
            </button>
            <button type="button" onClick={() => setShowAdjustWave(true)}>
              Adjust…
            </button>
            <button type="button" onClick={() => setSelection(null)}>
              Clear
            </button>
          </div>
        </div>
      )}

      {!selection && clipboard !== null && activeTrack && (
        <div className="editbar">
          <span className="editbar__range">
            <strong>{activeTrack.clip.name}</strong> clipboard {formatTime(clipboard)} → at{" "}
            <PastePointText
              playhead={playhead}
              track={activeTrack}
              filler={filler}
              fillerGap={fillerGap}
            />
          </span>
          <div className="editbar__actions">
            {fillerControls}
            <button type="button" onClick={() => void paste()}>
              Paste at playhead
            </button>
          </div>
        </div>
      )}

      {/* Holds the edit bar's place so the timeline never shifts under a drag
          when a selection appears or clears. */}
      {tracks.length > 0 && !(selection && selectedTrack) && !(!selection && clipboard !== null && activeTrack) && (
        <div className="editbar editbar--idle">
          <span className="editbar__range">
            Drag across a track to select · or click a point, then ←/→ to select (shift for bigger steps)
          </span>
        </div>
      )}

      {tracks.length === 0 ? (
        <EmptySession
          onRecord={() => setShowRecording(true)}
          onAddFiles={onAddFiles}
          canRecord={state.ready && !state.playing}
          isDragging={isDragging}
          isImporting={isImporting}
          importingName={importingName}
          onNewPattern={beat ? onNewPattern : undefined}
        />
      ) : (
        <>
          <div
            className="session__timeline"
            onPointerDownCapture={() => {
              setFollowPlayhead(false);
              arrowSelectRef.current = null;
            }}
          >
            <Timeline
              tracks={tracks}
              view={view}
              duration={duration}
              playhead={playhead}
              onViewChange={changeView}
              onSeek={seek}
              onTrackChange={onTrackChange}
              onTrackRemove={setRemovingClipId}
              removingClipId={removingClipId}
              onTrackUndo={(clipId) => void undo(clipId)}
              onTrackRename={onRenameTrack}
              onHoverTimeChange={setHoverTime}
              selection={selection}
              onSelectionChange={setSelection}
              activeClipId={activeClipId}
              onActiveTrackChange={setActiveClipId}
              tuneDrop={tuneDrop}
              beat={beat}
              onTrackEditPattern={beat ? onEditPattern : undefined}
              onTrackGenerateBeat={beat ? onGenerateBeat : undefined}
              onTrackOpenStem={mixingStem ? undefined : onOpenStem}
              onTrackReorder={onTrackReorder}
            />
          </div>

          <SessionMinimap
            tracks={tracks}
            view={view}
            duration={duration}
            onViewChange={changeView}
          />
        </>
      )}

      <footer className="statusbar">
        <span>
          <span className="statusbar__label">Playhead</span>
          <PlayheadText playhead={playhead} />
        </span>
        <span>
          <span className="statusbar__label">Pointer</span>
          {hoverTime !== null ? formatTime(hoverTime) : "—"}
        </span>
        <span>
          <span className="statusbar__label">Selection</span>
          {selection ? formatTime(selection.end - selection.start) : "—"}
        </span>
        {notice && <span className="statusbar__notice" role="status">{notice}</span>}
        <span className="statusbar__hint">
          drag or click + ←/→ to select · ⌘/Ctrl + C / X / V copy, cut, paste · ⌘/Ctrl + drag move track · space play/pause · ⌘/Ctrl + scroll zoom · shift + scroll pan
        </span>
      </footer>

      {showTunes && (
        <TunesPanel
          workspace={workspace}
          onWorkspaceChange={changeWorkspace}
          onClose={() => setShowTunes(false)}
          resolveDrop={resolveTuneDrop}
          onDragTarget={setTuneDrop}
          onDrop={(tune, target) => void dropTune(tune, target)}
        />
      )}

      {projectDialog && (
        <ProjectDialog
          mode={projectDialog}
          tracks={tracks}
          patterns={patterns}
          stems={stemsUsedBy(tracks, stems)}
          currentName={projectName}
          workspace={workspace}
          onWorkspaceChange={changeWorkspace}
          onSaved={(name) => {
            setProjectName(name);
            setSavedSnapshot(snapshot);
            if (closeAfterSave) void closeWindow();
          }}
          onOpened={(name, opened) => {
            onProjectOpened(opened);
            setProjectName(name);
            setSavedSnapshot(sessionSnapshot(opened.tracks, opened.patterns, opened.stems ?? []));
            setSelection(null);
            setLastEdited(null);
          }}
          onImported={(beats) => {
            onProjectOpened(beats);
            // Named after the file, but not saved in the workspace until it is.
            setProjectName(beats.name || null);
            setSelection(null);
            setLastEdited(null);
          }}
          onClose={() => {
            setProjectDialog(null);
            setCloseAfterSave(false);
          }}
        />
      )}

      {showExport && (
        <ExportDialog
          tracks={tracks}
          master={beat ? { gain: beat.masterGain, limiter: beat.limiter } : undefined}
          onClose={() => setShowExport(false)}
        />
      )}

      {showRecording && (
        <RecordingDialog
          onClose={() => setShowRecording(false)}
          onStop={async () => handleRecordingComplete(await stopRecording())}
        />
      )}

      {showAddTrack && (
        <AddTrackDialog
          clipboard={clipboard}
          playhead={playhead}
          defaultSeconds={duration > 0 ? duration : 10}
          isImporting={isImporting}
          onBlank={(seconds) => addTrack({ kind: "blank", seconds })}
          onClipboard={() => addTrack({ kind: "clipboard" })}
          onFile={onAddFiles}
          onTune={(tune) => onOpenPaths([tune.path])}
          currentProject={projectName}
          beatMode={!!beat}
          onProject={addFromProject}
          defaultStemName={nextStemName(stems)}
          onBeats={async (source, picked, stemName, fileTracks) => {
            if (stemName !== null) {
              await addFromProject({
                kind: "beatsStem",
                project: source,
                name: stemName,
                patterns: picked,
                tracks: fileTracks,
              });
              return;
            }
            // One at a time, so names and kept patterns settle before the next.
            for (const pattern of picked) {
              await addFromProject({ kind: "beat", project: source || "beats file", pattern });
            }
          }}
          onClose={() => setShowAddTrack(false)}
        />
      )}

      {showMakeStem && (
        <StemDialog
          tracks={tracks}
          initialIds={activeClipId !== null ? [activeClipId] : []}
          defaultName={nextStemName(stems)}
          onMake={async (clipIds, name) => {
            const clipId = await onMakeStem(clipIds, name);
            if (clipId === null) return;
            setActiveClipId(clipId);
            setSelection(null);
          }}
          onClose={() => setShowMakeStem(false)}
        />
      )}

      {showRepeat && selection && (
        <RepeatDialog
          selection={selection}
          onRepeat={handleRepeat}
          onClose={() => setShowRepeat(false)}
        />
      )}

      {showAdjustWave && selection && (
        <AdjustWaveDialog
          selection={selection}
          onClipUpdated={(clipInfo) => {
            onTrackChange(selection.clipId, { clip: clipInfo });
          }}
          onClose={() => setShowAdjustWave(false)}
        />
      )}

      {recovery !== null && recovery !== "checking" && (
        <ConfirmDialog
          title="Restore unsaved work?"
          message={`${
            recovery.projectName ? `Changes to "${recovery.projectName}"` : "A session"
          } (${recovery.trackCount} track${recovery.trackCount === 1 ? "" : "s"}) weren't saved when zwaveEditor last closed. The last autosave is from ${describeSavedAt(
            recovery.savedAt,
          )}.${tracks.length > 0 ? " Restoring replaces the tracks open now." : ""}`}
          // The dialog focuses its cancel button, so that is the safe choice:
          // Enter restores, and losing the work takes the red button.
          cancelText="Restore"
          confirmText="Discard"
          isDangerous={true}
          dismissable={false}
          onTop={true}
          onCancel={() => void restoreRecovery(recovery)}
          onConfirm={discardRecovery}
        />
      )}

      {showClosePrompt && (
        <ConfirmDialog
          title={
            insideStem ? "Close without saving?" : hasUnsavedWork ? "Save before closing?" : "Close zwaveEditor?"
          }
          message={[
            insideStem &&
              "You are inside a stem. Go back to the session to save the project; closing now loses any changes since it was last saved.",
            hasUnsavedWork &&
              !insideStem &&
              `${projectName ? `Your changes to "${projectName}"` : "This session"} ${
                projectName ? "aren't" : "isn't"
              } saved, and will be lost if you close without saving.`,
            patternDraftOpen &&
              "The pattern open in the editor hasn't been added to the session, so it won't be kept.",
          ]
            .filter(Boolean)
            .join(" ")}
          confirmText={hasUnsavedWork && !insideStem ? "Save…" : "Close anyway"}
          cancelText="Keep editing"
          isDangerous={!hasUnsavedWork || insideStem}
          onTop={true}
          secondaryText={hasUnsavedWork && !insideStem ? "Don't save" : undefined}
          onSecondary={() => {
            // The user chose to lose this work, so don't offer it back next launch.
            void clearRecovery()
              .catch(() => {})
              .finally(() => void closeWindow());
          }}
          onConfirm={() => {
            setShowClosePrompt(false);
            if (hasUnsavedWork && !insideStem) {
              setCloseAfterSave(true);
              setProjectDialog("save");
            } else {
              void closeWindow();
            }
          }}
          onCancel={() => setShowClosePrompt(false)}
        />
      )}

      {removingTrack && (
        <ConfirmDialog
          title="Delete this track?"
          message={`"${removingTrack.clip.name}" and any edits made to it will be removed from the session. This cannot be undone.${
            removingTrack.patternId ? " Its pattern stays in the Patterns menu." : ""
          }${
            removingTrack.stemId
              ? ` It is a stem, so the ${
                  stems.find((stem) => stem.id === removingTrack.stemId)?.tracks.length ?? 0
                } tracks inside it go too.`
              : ""
          }`}
          confirmText="Delete track"
          cancelText="Keep track"
          isDangerous={true}
          clearBackdrop={true}
          onConfirm={() => {
            setRemovingClipId(null);
            onTrackRemove(removingTrack.clip.id);
          }}
          onCancel={() => setRemovingClipId(null)}
        />
      )}

      {showConfirmCloseAll && (
        <ConfirmDialog
          title="Close all tracks?"
          message={`You have ${tracks.length} track${tracks.length !== 1 ? "s" : ""} open. This will close all of them${
            patterns.length > 0
              ? ` and clear the ${patterns.length} pattern${patterns.length !== 1 ? "s" : ""} in this project, unless saved`
              : ""
          }. This action cannot be undone.`}
          confirmText="Close all"
          cancelText="Keep open"
          isDangerous={true}
          onConfirm={() => {
            setShowConfirmCloseAll(false);
            setProjectName(null);
            onCloseAll();
          }}
          onCancel={() => setShowConfirmCloseAll(false)}
        />
      )}
    </div>
  );
}
