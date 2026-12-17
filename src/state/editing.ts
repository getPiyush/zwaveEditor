import { create } from "zustand";

import { repeatRange, reverseRange } from "../lib/api";
import { barSeconds, beatSeconds, gridSeconds } from "../lib/beat";
import { shiftGroup } from "../lib/clipSnap";
import type { NewTrackSource, ProjectItem, Selection, Track } from "../types";
import { useBeat } from "./beat";
import {
  addFromProject as addFromProjectToSession,
  addNewTrack,
  clipEdited,
  copySelection,
  editSelection,
  insertFile,
  makeStem as makeStemInSession,
  moveTracks,
  openPaths,
  pasteInto,
  removeTrack,
  setError,
  useSession,
} from "./session";
import { latestStep, redo as redoInHistory, undo as undoInHistory } from "./history";
import { toast } from "./toasts";
import { playhead, seek, seekUnclamped } from "./transport";
import { useView } from "./view";

interface EditingState {
  selection: Selection | null;
  /** The track last clicked; paste lands here when nothing is selected. */
  activeClipId: number | null;
  /** Length of what is on the clipboard, in seconds, or null if nothing is. */
  clipboard: number | null;
  /**
   * Blank filler: lets a paste land past a track's end, padding the gap with
   * silence, plus an optional extra gap of silence ahead of every paste.
   */
  filler: boolean;
  fillerGapDraft: string;
  /** Beat mode: tracks picked by their bars, to move together by drag or arrow keys. */
  pickedBeats: number[];
}

export const useEditing = create<EditingState>(() => ({
  selection: null,
  activeClipId: null,
  clipboard: null,
  filler: false,
  fillerGapDraft: "0",
  pickedBeats: [],
}));

const get = useEditing.getState;
const set = useEditing.setState;

/** Seconds of silence to put ahead of every paste. */
export function fillerGapOf(state: EditingState): number {
  return state.filler ? Math.max(Number(state.fillerGapDraft) || 0, 0) : 0;
}

/**
 * Where on a track, in clip time, a paste at the playhead lands. With blank
 * filler on it may lie past the clip's end; the gap is then filled with silence.
 */
export function pastePoint(track: Track, at: number, filler: boolean): number {
  const point = Math.max(at - track.offset, 0);
  return filler ? point : Math.min(point, track.clip.durationSecs);
}

function trackById(clipId: number | null | undefined): Track | undefined {
  return clipId == null ? undefined : useSession.getState().tracks.find((t) => t.clip.id === clipId);
}

export function useSelectedTrack(): Track | undefined {
  const clipId = useEditing((s) => s.selection?.clipId);
  return useSession((s) => (clipId === undefined ? undefined : s.tracks.find((t) => t.clip.id === clipId)));
}

export function useActiveTrack(): Track | undefined {
  const clipId = useEditing((s) => s.activeClipId);
  return useSession((s) => (clipId === null ? undefined : s.tracks.find((t) => t.clip.id === clipId)));
}

// Arrow-key selection: the fixed end (where the user clicked) and the end the
// arrows move, in clip time. Not state: nothing draws it.
let arrowAnchor: { clipId: number; anchor: number; edge: number } | null = null;

/** The timeline was clicked, so the next arrow press starts afresh. */
export function resetArrowSelect() {
  arrowAnchor = null;
}

export function setSelection(selection: Selection | null) {
  set({ selection });
}

/** Picks one beat, or with `add` adds it to the picked ones or takes it out. */
export function pickBeat(clipId: number, add: boolean) {
  const { pickedBeats } = get();
  if (!add) set({ pickedBeats: [clipId] });
  else if (pickedBeats.includes(clipId)) set({ pickedBeats: pickedBeats.filter((id) => id !== clipId) });
  else set({ pickedBeats: [...pickedBeats, clipId] });
}

export function clearPickedBeats() {
  if (get().pickedBeats.length > 0) set({ pickedBeats: [] });
}

/**
 * ←/→ move the picked beats together: one snap step (one beat with snap off),
 * or a bar with Shift. Returns false when none are picked, so the arrows go
 * on selecting as before.
 */
export function nudgePickedBeats(direction: -1 | 1, big: boolean): boolean {
  const { mode, beat } = useBeat.getState();
  const { tracks } = useSession.getState();
  const picked = tracks.filter((t) => get().pickedBeats.includes(t.clip.id));
  if (mode !== "beat" || picked.length === 0) return false;
  const step = big ? barSeconds(beat.bpm) : (gridSeconds(beat.snap, beat.bpm) ?? beatSeconds(beat.bpm));
  moveTracks(shiftGroup(new Map(picked.map((t) => [t.clip.id, t.offset])), direction * step));
  return true;
}

export function setActiveClipId(activeClipId: number | null) {
  set({ activeClipId });
}

export function setFiller(filler: boolean) {
  set({ filler });
}

export function setFillerGapDraft(fillerGapDraft: string) {
  set({ fillerGapDraft });
}

/** A track was just added: it becomes the active one, so a paste at the playhead lands on it. */
function focusNewTrack(clipId: number | null) {
  if (clipId === null) return;
  set({ activeClipId: clipId, selection: null });
}

export async function applyEdit(kind: "delete" | "crop") {
  const { selection } = get();
  if (!selection) return;
  const offset = trackById(selection.clipId)?.offset ?? 0;
  if (await editSelection(kind, selection)) {
    set({ selection: null });
    if (kind === "crop") seek(offset);
  }
}

export async function copy(cut: boolean) {
  const { selection } = get();
  if (!selection) return;
  const length = await copySelection(selection);
  if (length === null) return;
  set({ clipboard: length });
  if (cut) await applyEdit("delete");
}

/**
 * Pastes over the selection, or inserts at the playhead on the active track.
 * Either way the playhead ends up just after the pasted audio, so pasting
 * again lays down the next copy.
 */
export async function paste() {
  const state = get();
  const { clipboard, selection, filler } = state;
  if (clipboard === null) return;
  const selectedTrack = trackById(selection?.clipId);
  const activeTrack = trackById(state.activeClipId);
  let target: Selection;
  let offset: number;
  let silence = fillerGapOf(state);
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

  if (await pasteInto(target, silence)) {
    set({ activeClipId: target.clipId, selection: null });
    // Not `seek`: the session may have just grown past the duration it clamps to.
    seekUnclamped(offset + target.start + silence + clipboard);
  }
}

/** Whether a paste has somewhere to land right now. */
export function canPaste(state: EditingState = get()): boolean {
  return state.clipboard !== null && (state.selection !== null || trackById(state.activeClipId) !== undefined);
}

/**
 * Undoes or redoes the session's last step, whatever track it was on. The
 * selection is cleared, since the audio under it may have moved.
 */
async function step(run: () => Promise<string | null>) {
  try {
    if ((await run()) !== null) set({ selection: null });
  } catch (err) {
    setError(err instanceof Error ? err.message : String(err));
  }
}

/** ⌘Z. */
export const undo = () => step(undoInHistory);

/** Offers to undo the step just taken, for as long as it is the latest one. */
export function toastWithUndo(message: string) {
  const entry = latestStep();
  toast(message, { action: entry && { label: "Undo", run: () => void undo(), entry }, durationMs: 8000 });
}

/**
 * Deletes a track straight away, with Undo on the toast that says so, rather
 * than asking first.
 */
export function deleteTrack(clipId: number) {
  const track = trackById(clipId);
  if (!track) return;
  removeTrack(clipId);
  toastWithUndo(`Deleted "${track.clip.name}"${track.stemId ? " and the tracks inside it" : ""}`);
}
/** ⌘⇧Z. */
export const redo = () => step(redoInHistory);

export async function repeatSelection(count: number) {
  const { selection } = get();
  if (!selection) return;
  try {
    clipEdited(await repeatRange(selection.clipId, selection.start, selection.end, count), "Repeat");
    set({ selection: null });
  } catch {
    // The dialog stays open; nothing changed.
  }
}

/** Plays the selection backwards; it stays selected, to hear it or undo it. */
export async function reverseSelection() {
  const { selection } = get();
  if (!selection) return;
  try {
    clipEdited(await reverseRange(selection.clipId, selection.start, selection.end), "Reverse");
  } catch (err) {
    setError(err instanceof Error ? err.message : String(err));
  }
}

/** Selects the whole of the track being worked on. Returns whether there was one. */
export function selectAll(): boolean {
  const { selection, activeClipId } = get();
  const track = trackById(selection?.clipId) ?? trackById(activeClipId);
  if (!track) return false;
  arrowAnchor = null;
  set({ selection: { clipId: track.clip.id, start: 0, end: track.clip.durationSecs } });
  return true;
}

/**
 * ←/→ grow or shrink a selection from the point last clicked on a track: one
 * grid step in beat mode with snapping on, else 1% of the visible span. Shift
 * moves ten times as far. Returns whether there was a track to select on.
 */
export function arrowSelect(direction: -1 | 1, big: boolean): boolean {
  const { selection, activeClipId } = get();
  const track = trackById(selection?.clipId) ?? trackById(activeClipId);
  if (!track) return false;
  const length = track.clip.durationSecs;
  const clamp = (t: number) => Math.min(Math.max(t, 0), length);

  let anchor = arrowAnchor;
  const continuing =
    anchor !== null &&
    anchor.clipId === track.clip.id &&
    (selection
      ? selection.clipId === anchor.clipId &&
        Math.abs(selection.start - Math.min(anchor.anchor, anchor.edge)) < 1e-9 &&
        Math.abs(selection.end - Math.max(anchor.anchor, anchor.edge)) < 1e-9
      : anchor.anchor === anchor.edge);
  if (!continuing) {
    // A dragged selection is extended from its end; otherwise start at the playhead.
    if (selection) {
      anchor = { clipId: track.clip.id, anchor: selection.start, edge: selection.end };
    } else {
      const at = clamp(playhead.get() - track.offset);
      anchor = { clipId: track.clip.id, anchor: at, edge: at };
    }
  }

  const { mode, beat } = useBeat.getState();
  const grid = mode === "beat" ? gridSeconds(beat.snap, beat.bpm) : null;
  const { view } = useView.getState();
  const step = (grid ?? (view.end - view.start) / 100) * (big ? 10 : 1);
  const edge = clamp(anchor!.edge + direction * step);
  const next = { ...anchor!, edge };
  arrowAnchor = next;
  const start = Math.min(next.anchor, edge);
  const end = Math.max(next.anchor, edge);
  set({ activeClipId: track.clip.id, selection: end > start ? { clipId: track.clip.id, start, end } : null });
  return true;
}

/** Adds a blank track, or one of the clipboard at the playhead. */
export async function addTrack(source: NewTrackSource) {
  const offset = source.kind === "clipboard" ? playhead.get() : 0;
  focusNewTrack(await addNewTrack(source, offset));
}

export async function addFromProject(item: ProjectItem) {
  focusNewTrack(await addFromProjectToSession(item));
}

export async function makeStem(clipIds: number[], name: string) {
  focusNewTrack(await makeStemInSession(clipIds, name));
}

/** A tune dropped from the panel: a new track, or joined onto one. */
export async function dropTune(path: string, target: { kind: "new" } | { kind: "before" | "after"; clipId: number }) {
  if (target.kind === "new") {
    void openPaths([path]);
  } else if (await insertFile(target.clipId, path, target.kind === "after")) {
    set({ activeClipId: target.clipId, selection: null });
  }
}

/** Forgets the selection, as when a new session is loaded. */
export function resetEditing() {
  set({ selection: null });
}

/** A selection cannot outlive the track it belongs to, and neither can focus. Returns a cleanup. */
export function pruneEditing(): () => void {
  return useSession.subscribe((state, prev) => {
    if (state.tracks === prev.tracks) return;
    const { selection, activeClipId } = get();
    const has = (id: number) => state.tracks.some((t) => t.clip.id === id);
    if (selection && !has(selection.clipId)) set({ selection: null });
    if (activeClipId !== null && !has(activeClipId)) set({ activeClipId: null });
  });
}
