import { create } from "zustand";

import { closeClip, redoEdit, renameClip, undoEdit } from "../lib/api";
import type { ClipInfo, Marker, SavedPattern, Stem, Track } from "../types";
import { useSession } from "./session";

/**
 * Session-wide undo and redo.
 *
 * Every change made through the session's actions is recorded here, in the
 * order it was made: audio edits as clip and step counts (the audio itself
 * stays in Rust, which keeps each clip's versions), and everything else as the
 * session's tracks, patterns and stems before and after. Those lists are
 * shared, never copied, so an entry costs a few references.
 *
 * Inside a stem, undo covers that stem's edits only. Leaving the stem folds
 * everything done inside into one "Edit stem" step at the level above.
 *
 * Clips are closed only once nothing refers to them, the session or the
 * history, so undoing a delete brings the track back (see `collectClips`).
 */

/** What a project records, and what an undo puts back. */
export interface SessionShape {
  tracks: Track[];
  patterns: SavedPattern[];
  stems: Stem[];
  /** The song's section markers. */
  markers: Marker[];
}

/** Which project the session is, and how it stood when last saved. */
export interface ProjectState {
  projectName: string | null;
  savedSnapshot: string;
}

/** A change made in Rust to one clip: `steps` edits to its audio, or a rename. */
export type ClipStep =
  | { kind: "audio"; clipId: number; steps: number }
  | { kind: "rename"; clipId: number; from: string; to: string };

export type Entry =
  | {
      kind: "session";
      label: string;
      before: SessionShape;
      after: SessionShape;
      /** Consecutive changes with the same key, close together, merge into one step. */
      key?: string;
      at: number;
      /**
       * For a change that also leaves the project (closing everything), which
       * project it was, put back on undo. Other steps leave the name alone, so
       * that undoing an edit after "Save as" doesn't undo the name.
       */
      project?: { before: ProjectState; after: ProjectState };
    }
  | ({ kind: "clip"; label: string } & { step: ClipStep })
  | {
      /** Everything done inside a stem, as one step at the level above. */
      kind: "stem";
      label: string;
      steps: ClipStep[];
      before: SessionShape;
      after: SessionShape;
    };

/** The history of a level above an open stem, put aside until it is left. */
interface StashedLevel {
  undo: Entry[];
  redo: Entry[];
  /** The level's session when the stem was opened. */
  before: SessionShape;
}

interface HistoryState {
  undo: Entry[];
  redo: Entry[];
  stashed: StashedLevel[];
}

/** Steps kept per level. Older ones are dropped, and their clips closed if unused. */
const MAX_ENTRIES = 100;
/** Changes to the same thing this close together are one step, as when dragging a slider. */
const COALESCE_MS = 1000;

export const useHistory = create<HistoryState>(() => ({ undo: [], redo: [], stashed: [] }));

const get = useHistory.getState;
const set = useHistory.setState;

export function shapeOf(state: SessionShape): SessionShape {
  return { tracks: state.tracks, patterns: state.patterns, stems: state.stems, markers: state.markers };
}

function sameShape(a: SessionShape, b: SessionShape): boolean {
  return a.tracks === b.tracks && a.patterns === b.patterns && a.stems === b.stems && a.markers === b.markers;
}

/**
 * Whether two shapes hold the same session, track by track, even if the track
 * objects were remade along the way (a move and a move back).
 */
function sameContent(a: SessionShape, b: SessionShape): boolean {
  if (sameShape(a, b)) return true;
  if (a.patterns !== b.patterns || a.stems !== b.stems || a.markers !== b.markers) return false;
  if (a.tracks.length !== b.tracks.length) return false;
  return a.tracks.every((track, index) => {
    const other = b.tracks[index];
    if (track === other) return true;
    const keys = new Set([...Object.keys(track), ...Object.keys(other)]);
    return [...keys].every((key) => track[key as keyof Track] === other[key as keyof Track]);
  });
}

function last<T>(list: T[]): T | undefined {
  return list[list.length - 1];
}

function push(entry: Entry) {
  const undo = [...get().undo, entry];
  set({ undo: undo.length > MAX_ENTRIES ? undo.slice(undo.length - MAX_ENTRIES) : undo, redo: [] });
}

// ----- Recording -----

/** Records a change to the session's tracks, patterns or stems. */
export function recordSession(
  label: string,
  before: SessionShape,
  after: SessionShape,
  key?: string,
  project?: { before: ProjectState; after: ProjectState },
) {
  if (sameShape(before, after)) return;
  const now = performance.now();
  const top = last(get().undo);
  if (key && top?.kind === "session" && top.key === key && now - top.at < COALESCE_MS && get().redo.length === 0) {
    // A drag that ends back where it began (Esc, say) leaves no step at all.
    const rest = get().undo.slice(0, -1);
    set({ undo: sameContent(top.before, after) ? rest : [...rest, { ...top, after, at: now }] });
    return;
  }
  push({ kind: "session", label, before, after, key, at: now, project });
}

/** The step ⌘Z would undo now, if any. */
export function latestStep(): Entry | undefined {
  return last(get().undo);
}

/** What Undo and Redo would do now, by label; null if nothing. */
export const undoLabelNow = () => labelOf(last(get().undo));
export const redoLabelNow = () => labelOf(last(get().redo));

/** Records `steps` edits Rust just made to a clip's audio. */
export function recordAudio(label: string, clipId: number, steps: number) {
  if (steps > 0) push({ kind: "clip", label, step: { kind: "audio", clipId, steps } });
}

export function recordRename(clipId: number, from: string, to: string) {
  if (from !== to) push({ kind: "clip", label: "Rename", step: { kind: "rename", clipId, from, to } });
}

/** Forgets everything, as when another project replaces the session. */
export function clearHistory() {
  set({ undo: [], redo: [], stashed: [] });
}

// ----- Stems -----

/** A stem was opened: the level above keeps its history aside until the stem is left. */
export function enterStem(before: SessionShape) {
  const { undo, redo, stashed } = get();
  set({ undo: [], redo: [], stashed: [...stashed, { undo, redo, before }] });
}

function clipSteps(entries: Entry[]): ClipStep[] {
  return entries.flatMap((entry) =>
    entry.kind === "clip" ? [entry.step] : entry.kind === "stem" ? entry.steps : [],
  );
}

/**
 * `levels` stems were left, landing on a session that now stands as `after`.
 * Everything done inside becomes one step: the audio edits made in there, and
 * the session as it was when the outermost of them was opened.
 */
export function leaveStems(levels: number, after: SessionShape) {
  let { undo, redo, stashed } = get();
  let steps = clipSteps(undo);
  let before: SessionShape | null = null;
  for (let i = 0; i < levels && stashed.length > 0; i++) {
    const parent = stashed[stashed.length - 1];
    stashed = stashed.slice(0, -1);
    before = parent.before;
    if (i < levels - 1) {
      // A level passed through on the way out: its own edits came first.
      steps = [...clipSteps(parent.undo), ...steps];
    } else {
      undo = parent.undo;
      redo = parent.redo;
    }
  }
  set({ undo, redo, stashed });
  if (before && (steps.length > 0 || !sameShape(before, after))) {
    push({ kind: "stem", label: "Edit stem", steps, before, after });
  }
}

// ----- Undo and redo -----

export function labelOf(entry: Entry | undefined): string | null {
  return entry ? entry.label : null;
}

async function applyStep(step: ClipStep, direction: "undo" | "redo"): Promise<ClipInfo> {
  if (step.kind === "rename") return renameClip(step.clipId, direction === "undo" ? step.from : step.to);
  let clip: ClipInfo | null = null;
  for (let i = 0; i < step.steps; i++) {
    clip = await (direction === "undo" ? undoEdit(step.clipId) : redoEdit(step.clipId));
  }
  return clip!;
}

function replaceClip(clip: ClipInfo) {
  const { tracks } = useSession.getState();
  useSession.setState({
    tracks: tracks.map((track) => (track.clip.id === clip.id ? { ...track, clip } : track)),
  });
}

function setShape(shape: SessionShape) {
  useSession.setState(shapeOf(shape));
}

async function apply(entry: Entry, direction: "undo" | "redo") {
  if (entry.kind === "session") {
    setShape(direction === "undo" ? entry.before : entry.after);
    if (entry.project) useSession.setState(direction === "undo" ? entry.project.before : entry.project.after);
  } else if (entry.kind === "clip") {
    replaceClip(await applyStep(entry.step, direction));
  } else {
    const steps = direction === "undo" ? [...entry.steps].reverse() : entry.steps;
    for (const step of steps) await applyStep(step, direction);
    setShape(direction === "undo" ? entry.before : entry.after);
  }
}

// One undo or redo at a time: each waits on Rust, and the next depends on it.
let queue: Promise<unknown> = Promise.resolve();

function run(direction: "undo" | "redo"): Promise<string | null> {
  const step = queue.then(async () => {
    const from = direction === "undo" ? get().undo : get().redo;
    const entry = last(from);
    if (!entry || useSession.getState().mixingStem) return null;
    try {
      await apply(entry, direction);
    } catch (err) {
      // Rust no longer has that version (its per-clip history is bounded), so
      // this step and the ones before it can't be replayed faithfully.
      set(direction === "undo" ? { undo: [] } : { redo: [] });
      throw new Error(`Could not ${direction} ${entry.label.toLowerCase()}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const { undo, redo } = get();
    set(
      direction === "undo"
        ? { undo: undo.slice(0, -1), redo: [...redo, entry] }
        : { redo: redo.slice(0, -1), undo: [...undo, entry] },
    );
    return entry.label;
  });
  queue = step.catch(() => {});
  return step;
}

/** Undoes the last step. Resolves to its label, or null if there was none. */
export const undo = () => run("undo");
/** Redoes the last step undone. Resolves to its label, or null if there was none. */
export const redo = () => run("redo");

export const useUndoLabel = () => useHistory((s) => labelOf(last(s.undo)));
export const useRedoLabel = () => useHistory((s) => labelOf(last(s.redo)));

// ----- Clip lifetimes -----

function addShape(ids: Set<number>, shape: SessionShape) {
  shape.tracks.forEach((t) => ids.add(t.clip.id));
  shape.stems.forEach((stem) => stem.tracks.forEach((t) => ids.add(t.clip.id)));
}

function addEntries(ids: Set<number>, entries: Entry[]) {
  for (const entry of entries) {
    if (entry.kind === "clip") {
      ids.add(entry.step.clipId);
    } else {
      addShape(ids, entry.before);
      addShape(ids, entry.after);
      if (entry.kind === "stem") entry.steps.forEach((step) => ids.add(step.clipId));
    }
  }
}

/** Every clip the session or its history still refers to. */
function referencedClips(): Set<number> {
  const ids = new Set<number>();
  const session = useSession.getState();
  addShape(ids, session);
  session.stemTrail.forEach((level) => level.parentTracks.forEach((t) => ids.add(t.clip.id)));
  const { undo, redo, stashed } = get();
  addEntries(ids, undo);
  addEntries(ids, redo);
  for (const level of stashed) {
    addEntries(ids, level.undo);
    addEntries(ids, level.redo);
    addShape(ids, level.before);
  }
  return ids;
}

/**
 * Closes clips once nothing refers to them any more. Clips are seen as they
 * enter the session; the check runs a moment after any change, so an action
 * that removes a track and records the step in two calls is never caught in
 * between. Returns a cleanup.
 */
export function collectClips(): () => void {
  const seen = new Set<number>();
  let scheduled = false;
  const collect = () => {
    scheduled = false;
    const referenced = referencedClips();
    referenced.forEach((id) => seen.add(id));
    for (const id of seen) {
      if (!referenced.has(id)) {
        seen.delete(id);
        void closeClip(id).catch(() => {});
      }
    }
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(collect);
  };
  schedule();
  const stopSession = useSession.subscribe(schedule);
  const stopHistory = useHistory.subscribe(schedule);
  return () => {
    stopSession();
    stopHistory();
  };
}
