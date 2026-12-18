import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import {
  closeClip,
  copyRange,
  cropRange,
  deleteRange,
  importAudio,
  importProjectTrack,
  insertAudioFile,
  isSupportedFile,
  newBlankClip,
  newClipFromClipboard,
  openProject,
  pasteRange,
  pickAudioFiles,
  renameClip,
  renderMix,
  renderPattern,
  renderTransition,
  setMix,
  transportPause,
  transportSeek,
  transportState,
} from "../lib/api";
import { barSeconds, floorToBar, newPatternId, samePattern } from "../lib/beat";
import { setFxTempo } from "../lib/fx";
import { nextMarkerName } from "../lib/markers";
import type { TemplatePlan } from "../lib/templates";
import { transitionStart, type TransitionChoice } from "../lib/transition";
import { mixKey, newStemId, stemFamily, stemsUsedBy } from "../lib/stem";
import { moveItem } from "../lib/useReorder";
import { trackEnd } from "../lib/waveform";
import type {
  BeatTrack,
  ClipInfo,
  Marker,
  NewTrackSource,
  Pattern,
  ProjectItem,
  SavedPattern,
  Selection,
  Stem,
  Track,
} from "../types";
import { offerAsVocal, useBeat, changeBeat, type PatternEditor } from "./beat";
import { isCancelled, runJob } from "./jobs";
import {
  clearHistory,
  enterStem,
  leaveStems as leaveStemsInHistory,
  recordAudio,
  recordRename,
  recordSession,
  shapeOf,
} from "./history";

/** One stem opened from the level above: what to go back to, and how it stood. */
export interface StemLevel {
  stemId: string;
  /** The stem's own track, one of `parentTracks`. */
  clipId: number;
  /** The tracks of the level above, as they were when the stem was opened. */
  parentTracks: Track[];
  /** `mixKey` of the stem's tracks when it was opened, to tell if they changed. */
  enteredKey: string;
}

interface SessionState {
  /** The tracks on screen: the session's, or the open stem's. */
  tracks: Track[];
  /** Every pattern made in this project, kept even once its tracks are gone. */
  patterns: SavedPattern[];
  /**
   * Every stem in the session, nested ones too. The one open right now has
   * its tracks in `tracks`; its entry here is brought up to date on leaving.
   */
  stems: Stem[];
  /** The stems opened, outermost first. Empty at the session's top level. */
  stemTrail: StemLevel[];
  /** Where the song's sections start (Intro, Build, Drop…), in time order. */
  markers: Marker[];
  /** A stem is being mixed down. */
  mixingStem: boolean;
  /** The file being imported right now, if any. */
  importing: string | null;
  /** Files are being dragged over the window. */
  isDragging: boolean;
  error: string | null;
  /** The project this session was last saved as or opened from. */
  projectName: string | null;
  /** `sessionSnapshot` when last saved or opened, against which the session counts as unsaved. */
  savedSnapshot: string;
}

/** Everything a saved project records, to tell whether the session has moved on from it. */
export function sessionSnapshot(tracks: Track[], patterns: SavedPattern[], stems: Stem[], markers: Marker[] = []): string {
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
    markers,
  ]);
}

export const EMPTY_SESSION = sessionSnapshot([], [], []);

export const useSession = create<SessionState>(() => ({
  tracks: [],
  patterns: [],
  stems: [],
  stemTrail: [],
  markers: [],
  mixingStem: false,
  importing: null,
  isDragging: false,
  error: null,
  projectName: null,
  savedSnapshot: EMPTY_SESSION,
}));

const get = useSession.getState;
const set = useSession.setState;

// ----- Derived values -----

/** The session runs until its last track ends. */
export function sessionDuration(tracks: Track[]): number {
  return tracks.reduce((longest, track) => Math.max(longest, trackEnd(track)), 0);
}

// The snapshot is a JSON string of the whole session, so it is worth not
// rebuilding for every component that asks. Kept for the last inputs seen.
let snapshotCache: {
  tracks: Track[];
  patterns: SavedPattern[];
  stems: Stem[];
  markers: Marker[];
  value: string;
} | null = null;

export function snapshotOf(state: Pick<SessionState, "tracks" | "patterns" | "stems" | "markers">): string {
  const c = snapshotCache;
  if (
    c &&
    c.tracks === state.tracks &&
    c.patterns === state.patterns &&
    c.stems === state.stems &&
    c.markers === state.markers
  ) {
    return c.value;
  }
  const value = sessionSnapshot(state.tracks, state.patterns, state.stems, state.markers);
  snapshotCache = { tracks: state.tracks, patterns: state.patterns, stems: state.stems, markers: state.markers, value };
  return value;
}

/**
 * Inside a stem the snapshot is of the stem's tracks, so it says nothing about
 * the session; count it as unsaved until back at the top.
 */
export function hasUnsavedWork(state: SessionState): boolean {
  if (state.stemTrail.length > 0) return true;
  const snapshot = snapshotOf(state);
  return snapshot !== EMPTY_SESSION && snapshot !== state.savedSnapshot;
}

export function canSave(state: SessionState): boolean {
  return state.stemTrail.length === 0 && (state.tracks.length > 0 || state.patterns.length > 0);
}

export const useDuration = () => useSession((s) => sessionDuration(s.tracks));
export const useInsideStem = () => useSession((s) => s.stemTrail.length > 0);
export const useHasUnsavedWork = () => useSession(hasUnsavedWork);
export const useCanSave = () => useSession(canSave);

/** Names of the stems opened, outermost first. */
export function useStemTrailNames(): string[] {
  return useSession(
    useShallow((s) =>
      s.stemTrail.map(
        (level) => level.parentTracks.find((t) => t.clip.id === level.clipId)?.clip.name ?? "Stem",
      ),
    ),
  );
}

/** The stems the tracks on screen use, as a project saves them. */
export function savedStems(state: SessionState = get()): Stem[] {
  return stemsUsedBy(state.tracks, state.stems);
}

// ----- Helpers -----

/** Records a failure for the user to see. A cancellation they asked for is not one. */
function fail(err: unknown) {
  if (!isCancelled(err)) set({ error: message(err) });
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function setError(error: string | null) {
  set({ error });
}

function newTrack(clip: ClipInfo, extra: Partial<Track> = {}): Track {
  return { clip, gain: 1, muted: false, soloed: false, inMaster: true, offset: 0, ...extra };
}

/**
 * Changes the session and records the change for undo, as one step. `key`
 * merges a run of changes to the same thing (a slider being dragged) into one.
 */
function commit(label: string, update: Partial<SessionState>, key?: string) {
  const before = shapeOf(get());
  set(update);
  recordSession(label, before, shapeOf(get()), key);
}

function commitTracks(label: string, update: (current: Track[]) => Track[], key?: string) {
  commit(label, { tracks: update(get().tracks) }, key);
}

function replaceClip(clip: ClipInfo) {
  set({ tracks: get().tracks.map((track) => (track.clip.id === clip.id ? { ...track, clip } : track)) });
}

/** The playhead, or the start if there is no engine. Pauses playback first if asked. */
async function playheadNow(pause = false): Promise<number> {
  try {
    if (pause) await transportPause();
    return (await transportState()).positionSecs;
  } catch {
    return 0;
  }
}

/**
 * Swaps in a clip Rust just edited, and records the edit for undo: as many
 * steps as its version moved on, since one command may make several edits.
 */
function clipChanged(label: string, clip: ClipInfo) {
  const before = get().tracks.find((track) => track.clip.id === clip.id)?.clip;
  replaceClip(clip);
  recordAudio(label, clip.id, before ? clip.version - before.version : 1);
}

/** Runs a command that edits a clip's audio. Returns whether it worked. */
async function clipCommand(label: string, run: () => Promise<ClipInfo>): Promise<boolean> {
  try {
    clipChanged(label, await run());
    set({ error: null });
    return true;
  } catch (err) {
    fail(err);
    return false;
  }
}

// Guards against a second import batch, or a second stem mix, starting while one is in flight.
let importBusy = false;
let stemBusy = false;
let blankCount = 0;
let copiedCount = 0;

// ----- Opening files -----

export async function openPaths(paths: string[]) {
  if (importBusy || paths.length === 0) return;
  importBusy = true;
  set({ error: null });

  const failures: string[] = [];
  const imported: Track[] = [];

  for (const path of paths) {
    const name = path.split("/").pop() ?? path;
    set({ importing: name });
    try {
      if (!isSupportedFile(path)) throw new Error("unsupported file type");
      imported.push(newTrack(await runJob(`Importing ${name}`, (job) => importAudio(path, job))));
    } catch (err) {
      // Cancelling one file stops the batch; what came in before it stays.
      if (isCancelled(err)) break;
      failures.push(`${name}: ${message(err)}`);
    }
  }

  // One state update for the batch, so the mix is published once.
  if (imported.length > 0) {
    commitTracks(imported.length === 1 ? "Add track" : "Add tracks", (current) => [...current, ...imported]);
  }
  // A single file added in Beat mode may well be a vocal to build a beat on.
  if (imported.length === 1) offerAsVocal(imported[0].clip.id);
  if (failures.length > 0) {
    set({
      error:
        failures.length === 1
          ? `Could not open ${failures[0]}`
          : `Could not open ${failures.length} files — ${failures.join("; ")}`,
    });
  }

  set({ importing: null });
  importBusy = false;
}

export async function browseForFiles() {
  try {
    await openPaths(await pickAudioFiles());
  } catch (err) {
    fail(err);
  }
}

// ----- Editing clips -----

/** Applies a destructive edit. Returns whether it went through. */
export function editSelection(kind: "delete" | "crop", selection: Selection) {
  const edit = kind === "delete" ? deleteRange : cropRange;
  return clipCommand(kind === "delete" ? "Delete" : "Crop", () =>
    edit(selection.clipId, selection.start, selection.end),
  );
}

/** Copies a selection. Returns the clipboard's length, or null if it failed. */
export async function copySelection(selection: Selection): Promise<number | null> {
  try {
    const length = await copyRange(selection.clipId, selection.start, selection.end);
    set({ error: null });
    return length;
  } catch (err) {
    fail(err);
    return null;
  }
}

/** Pastes over a range of a track, or inserts when the range is empty. */
export function pasteInto(target: Selection, silence: number) {
  return clipCommand("Paste", () => pasteRange(target.clipId, target.start, target.end, silence));
}

export async function renameTrack(clipId: number, name: string) {
  const from = get().tracks.find((track) => track.clip.id === clipId)?.clip.name;
  try {
    const clip = await renameClip(clipId, name);
    replaceClip(clip);
    if (from !== undefined) recordRename(clipId, from, clip.name);
    set({ error: null });
  } catch (err) {
    fail(err);
  }
}

/** Joins a whole file onto a track, before or after what is there. */
export function insertFile(clipId: number, path: string, atEnd: boolean) {
  const name = path.split(/[\\/]/).pop() ?? path;
  return clipCommand("Insert file", () => runJob(`Adding ${name}`, (job) => insertAudioFile(clipId, path, atEnd, job)));
}

/** Puts a clip edited elsewhere (a dialog, say) back on its track, recording the edit. */
export function clipEdited(clip: ClipInfo, label = "Adjust") {
  clipChanged(label, clip);
}

// ----- Tracks -----

/** What undo calls a change to these track settings. */
function changeLabel(changes: Partial<Track>): string {
  const keys = Object.keys(changes);
  if (keys.length !== 1) return "Track settings";
  return (
    {
      gain: "Volume",
      muted: "Mute",
      soloed: "Solo",
      inMaster: "Master",
      offset: "Move track",
      fx: "Effects",
    } as Record<string, string>
  )[keys[0]] ?? "Track settings";
}

export function changeTrack(clipId: number, changes: Partial<Track>) {
  commitTracks(
    changeLabel(changes),
    (current) => current.map((track) => (track.clip.id === clipId ? { ...track, ...changes } : track)),
    `track:${clipId}:${Object.keys(changes).sort().join(",")}`,
  );
}

/** The same settings on several tracks (every copy on a beat's row), as one undo step. */
export function changeTracks(clipIds: number[], changes: Partial<Track>) {
  if (clipIds.length === 1) return changeTrack(clipIds[0], changes);
  const ids = new Set(clipIds);
  commitTracks(
    changeLabel(changes),
    (current) => current.map((track) => (ids.has(track.clip.id) ? { ...track, ...changes } : track)),
    `tracks:${[...ids].sort((x, y) => x - y).join(",")}:${Object.keys(changes).sort().join(",")}`,
  );
}

/**
 * Moves several tracks at once, as one undo step: a run of moves of the same
 * tracks (a drag) merges into one.
 */
export function moveTracks(offsets: Map<number, number>) {
  if (offsets.size === 0) return;
  const ids = [...offsets.keys()].sort((x, y) => x - y).join(",");
  commitTracks(
    offsets.size === 1 ? "Move track" : "Move beats",
    (current) =>
      current.map((track) =>
        offsets.has(track.clip.id) ? { ...track, offset: Math.max(0, offsets.get(track.clip.id)!) } : track,
      ),
    `move:${ids}`,
  );
}

/**
 * Deletes a track, and with a stem track, the stem and every stem inside it.
 * Its clips close once undo no longer needs them.
 */
export function removeTrack(clipId: number) {
  const { tracks, stems } = get();
  const removed = tracks.find((track) => track.clip.id === clipId);
  const family = removed?.stemId ? stemFamily(removed.stemId, stems) : new Set<string>();
  commit("Delete track", {
    tracks: tracks.filter((track) => track.clip.id !== clipId),
    stems: family.size > 0 ? stems.filter((stem) => !family.has(stem.id)) : stems,
  });
}

export function reorderTracks(from: number, slot: number) {
  commitTracks("Reorder tracks", (current) => moveItem(current, from, slot));
}

/** Puts the tracks in this order, by clip id; any left out keep their place at the end. */
export function orderTracks(clipIds: number[]) {
  commitTracks("Reorder tracks", (current) => {
    const byId = new Map(current.map((track) => [track.clip.id, track]));
    const next = clipIds.flatMap((id) => byId.get(id) ?? []);
    const placed = new Set(clipIds);
    const rest = current.filter((track) => !placed.has(track.clip.id));
    const result = [...next, ...rest];
    return result.every((track, index) => track === current[index]) ? current : result;
  });
}

export function addRecording(clip: ClipInfo) {
  commitTracks("Record", (current) => [...current, newTrack(clip)]);
  offerAsVocal(clip.id);
}

/** Adds a blank track, or one holding the clipboard. Returns its id, or null. */
export async function addNewTrack(source: NewTrackSource, offset: number): Promise<number | null> {
  try {
    const clip =
      source.kind === "blank"
        ? await newBlankClip(source.seconds, `Blank ${(blankCount += 1)}`)
        : await newClipFromClipboard(`Copied ${(copiedCount += 1)}`);
    commitTracks("Add track", (current) => [...current, newTrack(clip, { offset })]);
    set({ error: null });
    return clip.id;
  } catch (err) {
    fail(err);
    return null;
  }
}

// ----- The whole session -----

/**
 * Empties the session, as one undo step that also puts back which project it
 * was. Its clips close once undo no longer needs them. Only offered at the
 * session's top level.
 */
export function closeAll() {
  const before = get();
  const project = { projectName: before.projectName, savedSnapshot: before.savedSnapshot };
  set({ tracks: [], patterns: [], stems: [], stemTrail: [], markers: [], error: null, projectName: null });
  recordSession("Close all", shapeOf(before), shapeOf(get()), undefined, {
    before: project,
    after: { projectName: null, savedSnapshot: before.savedSnapshot },
  });
}

/** What can replace the session: a project opened (with its stems), or a beats file (with none). */
export interface SessionContents {
  tracks: Track[];
  patterns: SavedPattern[];
  stems?: Stem[];
  markers?: Marker[];
}

/** Swaps the whole session for an opened project's tracks, patterns and stems. Undo starts afresh. */
export function replaceSession(opened: SessionContents) {
  clearHistory();
  set({
    tracks: opened.tracks,
    patterns: opened.patterns,
    stems: opened.stems ?? [],
    stemTrail: [],
    markers: opened.markers ?? [],
    error: null,
  });
}

/** Records that the session now matches the project `name` on disk. */
export function markSaved(name: string, snapshot = snapshotOf(get())) {
  set({ projectName: name, savedSnapshot: snapshot });
}

export function setProjectName(projectName: string | null) {
  set({ projectName });
}

// ----- Patterns -----

/**
 * Updates a kept pattern and every track made from it, or adds a track. An
 * added track only reuses a kept pattern if the grid is unchanged; anything
 * else is kept as a new pattern, so the earlier one is never overwritten.
 */
export async function commitPattern(pattern: Pattern, editor: PatternEditor) {
  const saved = get().patterns.find((p) => p.id === editor.patternId);

  if (saved && editor.updating) {
    const linked = get().tracks.filter((t) => t.patternId === saved.id);
    const clips = await Promise.all(
      linked.map((t) =>
        runJob(`Rendering ${t.clip.name}`, (job) =>
          renderPattern(pattern, t.clip.name.replace(/\d+(\.\d+)? BPM$/, `${pattern.bpm} BPM`), job),
        ),
      ),
    );
    // The old clips close once undo no longer needs them.
    commit("Update pattern", {
      patterns: get().patterns.map((p) => (p.id === saved.id ? { ...p, pattern } : p)),
      tracks: get().tracks.map((t) => {
        const index = linked.findIndex((l) => l.clip.id === t.clip.id);
        return index < 0 ? t : { ...t, clip: clips[index] };
      }),
    });
    return;
  }

  const entry: SavedPattern =
    saved && samePattern(saved.pattern, pattern)
      ? saved
      : { id: newPatternId(), name: `Beat ${get().patterns.length + 1}`, pattern };

  const clip = await runJob(`Rendering ${entry.name}`, (job) =>
    renderPattern(pattern, `${entry.name} · ${pattern.bpm} BPM`, job),
  );

  // New patterns land at the start of the session-grid bar the playhead is in.
  let offset = 0;
  try {
    offset = floorToBar((await transportState()).positionSecs, useBeat.getState().beat.bpm);
  } catch {
    /* No engine; start of the session. */
  }
  commit("Add pattern", {
    patterns: entry !== saved ? [...get().patterns, entry] : get().patterns,
    tracks: [...get().tracks, newTrack(clip, { offset, patternId: entry.id })],
  });
}

/**
 * Gives a kept pattern a new length, with its gaps, and re-renders every
 * track made from it, as one undoable change.
 */
export async function setPatternLength(patternId: string, length: Pick<Pattern, "bars" | "sections">) {
  const saved = get().patterns.find((p) => p.id === patternId);
  if (!saved) return;
  const pattern: Pattern = { ...saved.pattern, bars: length.bars, sections: length.sections };
  await commitPattern(pattern, { pattern, patternId, updating: true });
}

/**
 * Places the beat a track was made from once more, as a track of its own just
 * after the last track made from that pattern, so it can be dragged to leave
 * whatever gap is wanted. It is rendered from the pattern, with the same mix
 * and effects. Returns the new track's clip id, or null.
 */
export async function duplicateBeat(clipId: number): Promise<number | null> {
  const { tracks, patterns } = get();
  const source = tracks.find((t) => t.clip.id === clipId);
  const saved = patterns.find((p) => p.id === source?.patternId);
  if (!source || !saved) return null;
  try {
    const clip = await runJob(`Rendering ${saved.name}`, (job) =>
      renderPattern(saved.pattern, source.clip.name, job),
    );
    const siblings = get().tracks.filter((t) => t.patternId === saved.id);
    const offset = Math.max(...siblings.map((t) => t.offset + t.clip.durationSecs), 0);
    const copy: Track = { ...source, clip, soloed: false, offset };
    commitTracks("Add beat copy", (current) => {
      const last = Math.max(...current.map((t, i) => (t.patternId === saved.id ? i : -1)));
      const next = [...current];
      next.splice(last < 0 ? next.length : last + 1, 0, copy);
      return next;
    });
    set({ error: null });
    return clip.id;
  } catch (err) {
    fail(err);
    return null;
  }
}

// ----- Section markers -----

/** Markers in time order, so each section runs to the next one. */
function sortedMarkers(markers: Marker[]): Marker[] {
  return [...markers].sort((a, b) => a.startSecs - b.startSecs);
}

let markerCount = 0;

/** Adds a section marker at `startSecs`. Returns its id. */
export function addMarker(name: string, startSecs: number): string {
  const id = `m${Date.now().toString(36)}${(markerCount += 1)}`;
  commit("Add marker", { markers: sortedMarkers([...get().markers, { id, name, startSecs: Math.max(0, startSecs) }]) });
  return id;
}

/** Changes a marker's name or start. A drag's moves merge into one undo step. */
export function changeMarker(id: string, changes: Partial<Pick<Marker, "name" | "startSecs">>) {
  const label = changes.name !== undefined ? "Rename marker" : "Move marker";
  commit(
    label,
    {
      markers: sortedMarkers(
        get().markers.map((m) =>
          m.id === id ? { ...m, ...changes, startSecs: Math.max(0, changes.startSecs ?? m.startSecs) } : m,
        ),
      ),
    },
    `marker:${id}:${Object.keys(changes).sort().join(",")}`,
  );
}

/** Adds a marker at the playhead (its bar, in beat mode), named as the next section of a song. */
export async function addMarkerAtPlayhead(): Promise<string> {
  const at = await playheadNow();
  const { mode, beat } = useBeat.getState();
  const start = mode === "beat" ? floorToBar(at, beat.bpm) : at;
  return addMarker(nextMarkerName(get().markers), start);
}

export function removeMarker(id: string) {
  commit("Delete marker", { markers: get().markers.filter((m) => m.id !== id) });
}

/**
 * Adds a snare roll, riser, downlifter or impact at the session tempo, placed
 * around the playhead (see `transitionStart`). Returns its clip id, or null.
 */
export async function addTransition(choice: TransitionChoice): Promise<number | null> {
  const { bpm } = useBeat.getState().beat;
  try {
    const clip = await renderTransition(choice.kind, choice.bars, bpm, choice.label);
    const offset = transitionStart(choice, await playheadNow(), bpm);
    commitTracks("Add transition", (current) => [...current, newTrack(clip, { offset })]);
    set({ error: null });
    return clip.id;
  } catch (err) {
    fail(err);
    return null;
  }
}

/**
 * What an action adding things from elsewhere will put in the session, held
 * back until it is done so it all lands as one undo step.
 */
interface Additions {
  patterns: SavedPattern[];
  stems: Stem[];
}

const noAdditions = (): Additions => ({ patterns: [], stems: [] });

/**
 * Makes a pattern from another project one of this session's, adding it to
 * `adding`. An identical one already here (or already being added) is reused;
 * otherwise it gets a fresh id, and the project's name if its own is taken.
 */
function adoptPattern(saved: SavedPattern, project: string, adding: Additions): SavedPattern {
  const patterns = [...get().patterns, ...adding.patterns];
  const existing = patterns.find((p) => samePattern(p.pattern, saved.pattern));
  if (existing) return existing;
  const taken = new Set(patterns.map((p) => p.name));
  let name = taken.has(saved.name) ? `${saved.name} (${project})` : saved.name;
  for (let n = 2; taken.has(name); n++) name = `${saved.name} (${project} ${n})`;
  const entry = { id: newPatternId(), name, pattern: saved.pattern };
  adding.patterns.push(entry);
  return entry;
}

/** Puts what an action gathered into the session, with its track, as one undo step. */
function commitAdditions(label: string, adding: Additions, tracks: Track[]) {
  commit(label, {
    patterns: adding.patterns.length > 0 ? [...get().patterns, ...adding.patterns] : get().patterns,
    stems: adding.stems.length > 0 ? [...get().stems, ...adding.stems] : get().stems,
    tracks: [...get().tracks, ...tracks],
  });
}

/**
 * Adds a beat from the beat generator: kept as a project pattern, rendered,
 * and placed under the vocal. Optionally moves the session to its tempo.
 */
export async function addGeneratedBeat(beat: {
  pattern: Pattern;
  name: string;
  offset: number;
  setTempo: boolean;
}) {
  const entry: SavedPattern = {
    id: newPatternId(),
    name: beat.name.replace(/ · \d+(\.\d+)? BPM$/, ""),
    pattern: beat.pattern,
  };
  const clip = await runJob(`Rendering ${beat.name}`, (job) => renderPattern(beat.pattern, beat.name, job));
  commitAdditions("Add beat", { patterns: [entry], stems: [] }, [
    newTrack(clip, { offset: Math.max(0, beat.offset), patternId: entry.id }),
  ]);
  if (beat.setTempo) changeBeat({ bpm: beat.pattern.bpm });
  set({ error: null });
}

// ----- Genre templates -----

/**
 * Adds a genre template: a track per part, a riser on each build and the
 * song's section markers, after whatever the session holds, as one undo step.
 * Moves the session to the template's tempo. Returns how many tracks it added.
 */
export async function addTemplate(plan: TemplatePlan, name: string): Promise<number> {
  const bar = barSeconds(plan.bpm);
  const end = sessionDuration(get().tracks);
  // After what is there, on a bar line, so the grid lines up with it.
  const start = end > 0 ? Math.ceil(end / bar - 1e-6) * bar : 0;
  const rendered: ClipInfo[] = [];
  try {
    const patterns: SavedPattern[] = [];
    const tracks: Track[] = [];
    for (const part of plan.parts) {
      const entry: SavedPattern = { id: newPatternId(), name: `${name} ${part.name}`, pattern: part.pattern };
      const clip = await runJob(`Rendering ${entry.name}`, (job) =>
        renderPattern(part.pattern, `${entry.name} · ${plan.bpm} BPM`, job),
      );
      rendered.push(clip);
      patterns.push(entry);
      tracks.push(newTrack(clip, { offset: start, patternId: entry.id, fx: part.fx }));
    }
    for (const riser of plan.transitions) {
      const clip = await renderTransition(riser.kind, riser.bars, plan.bpm, riser.label);
      rendered.push(clip);
      tracks.push(newTrack(clip, { offset: start + riser.bar * bar }));
    }
    let count = 0;
    const markers = plan.markers.map((m) => ({
      id: `m${Date.now().toString(36)}t${(count += 1)}`,
      name: m.name,
      startSecs: start + m.bar * bar,
    }));
    commit(`Add ${name} template`, {
      patterns: [...get().patterns, ...patterns],
      tracks: [...get().tracks, ...tracks],
      markers: sortedMarkers([...get().markers, ...markers]),
    });
    changeBeat({ bpm: plan.bpm });
    set({ error: null });
    return tracks.length;
  } catch (err) {
    // Nothing was added, so the clips made so far go.
    rendered.forEach((clip) => void closeClip(clip.id).catch(() => {}));
    fail(err);
    return 0;
  }
}

// ----- Stems -----

/**
 * Mixes the chosen tracks down into one stem track, which takes the place of
 * the first of them. The stem starts where the earliest of them does.
 * Returns the stem track's clip id, or null if it failed.
 */
export async function makeStem(clipIds: number[], name: string): Promise<number | null> {
  const chosen = get().tracks.filter((track) => clipIds.includes(track.clip.id));
  if (chosen.length === 0 || stemBusy) return null;
  stemBusy = true;
  set({ mixingStem: true });
  try {
    const start = Math.min(...chosen.map((track) => track.offset));
    const members = chosen.map((track) => ({ ...track, offset: track.offset - start }));
    const stemName = name.trim() || "Stem";
    const clip = await runJob(`Mixing ${stemName}`, (job) => renderMix(members, stemName, job));
    const stem: Stem = { id: newStemId(), name: stemName, tracks: members };
    const track = newTrack(clip, { offset: start, stemId: stem.id });
    const current = get().tracks;
    const first = current.findIndex((t) => clipIds.includes(t.clip.id));
    const kept = current.filter((t) => !clipIds.includes(t.clip.id));
    const at = current.slice(0, Math.max(first, 0)).filter((t) => !clipIds.includes(t.clip.id)).length;
    commit("Make stem", { stems: [...get().stems, stem], tracks: [...kept.slice(0, at), track, ...kept.slice(at)] });
    set({ error: null });
    return clip.id;
  } catch (err) {
    fail(err);
    return null;
  } finally {
    stemBusy = false;
    set({ mixingStem: false });
  }
}

/** Opens a stem track to work on the tracks inside it. The playhead keeps its place. */
export async function openStem(clipId: number) {
  if (stemBusy) return;
  const { tracks, stems } = get();
  const track = tracks.find((t) => t.clip.id === clipId);
  const stem = stems.find((s) => s.id === track?.stemId);
  if (!track || !stem) return;
  const at = await playheadNow(true);
  const level: StemLevel = {
    stemId: stem.id,
    clipId,
    parentTracks: get().tracks,
    enteredKey: mixKey(stem.tracks),
  };
  enterStem(shapeOf(get()));
  set({ stemTrail: [...get().stemTrail, level], tracks: stem.tracks });
  void transportSeek(Math.max(0, at - track.offset)).catch(() => {});
}

/**
 * Goes back up to `depth` stems deep (0 is the session). Each stem left is
 * mixed down again if its tracks changed, and that change carries up to the
 * stems around it. A stem left with no tracks is removed.
 */
export async function leaveStems(depth: number) {
  let trail = get().stemTrail;
  if (trail.length <= depth || stemBusy) return;
  const levels = trail.length - depth;
  stemBusy = true;
  set({ mixingStem: true });
  // New clips are closed again if any level fails, so a failure changes nothing.
  const rendered: number[] = [];
  try {
    let at = await playheadNow(true);
    let current = get().tracks;
    let all = get().stems;
    while (trail.length > depth) {
      const level = trail[trail.length - 1];
      const stemTrack = level.parentTracks.find((t) => t.clip.id === level.clipId);
      let parent = level.parentTracks;
      if (current.length === 0 || !stemTrack) {
        parent = parent.filter((t) => t.clip.id !== level.clipId);
        all = all.filter((stem) => stem.id !== level.stemId);
      } else {
        if (mixKey(current) !== level.enteredKey) {
          const tracks = current;
          const clip = await runJob(`Mixing ${stemTrack.clip.name}`, (job) =>
            renderMix(tracks, stemTrack.clip.name, job),
          );
          rendered.push(clip.id);
          parent = parent.map((t) => (t.clip.id === level.clipId ? { ...t, clip } : t));
        }
        const members = current;
        const name = stemTrack.clip.name;
        // Left alone, the list stays the same list, so undo sees no change.
        if (all.some((stem) => stem.id === level.stemId && (stem.tracks !== members || stem.name !== name))) {
          all = all.map((stem) => (stem.id === level.stemId ? { ...stem, name, tracks: members } : stem));
        }
      }
      at += stemTrack?.offset ?? 0;
      current = parent;
      trail = trail.slice(0, -1);
    }
    // The clips replaced close once undo no longer needs them.
    set({ stems: all, stemTrail: trail, tracks: current, error: null });
    leaveStemsInHistory(levels, shapeOf(get()));
    void transportSeek(at).catch(() => {});
  } catch (err) {
    rendered.forEach((id) => void closeClip(id));
    fail(err);
  } finally {
    stemBusy = false;
    set({ mixingStem: false });
  }
}

/**
 * Opens a saved project as one stem track: every track of it, mixed down,
 * with its patterns and stems brought along so the stem can be opened and
 * changed here. The project's own timeline is kept inside the stem.
 */
async function stemFromProject(project: string, offset: number, adding: Additions): Promise<Track> {
  const opened = await runJob(`Opening ${project}`, (job) => openProject(project, job));
  const nestedStems = opened.stems ?? [];
  try {
    if (opened.tracks.length === 0) throw new Error(`${project} has no tracks to make a stem of`);
    const stemIds = new Map(nestedStems.map((stem) => [stem.id, newStemId()]));
    const kept = new Map(opened.patterns.map((p) => [p.id, p]));
    const adopt = (track: Track): Track => {
      const saved = track.patternId ? kept.get(track.patternId) : undefined;
      return {
        ...track,
        patternId: saved ? adoptPattern(saved, project, adding).id : undefined,
        stemId: track.stemId ? stemIds.get(track.stemId) : undefined,
      };
    };
    const members = opened.tracks.map(adopt);
    const clip = await runJob(`Mixing ${project}`, (job) => renderMix(members, project, job));
    const stem: Stem = { id: newStemId(), name: project, tracks: members };
    const nested = nestedStems.map((s) => ({
      id: stemIds.get(s.id)!,
      name: s.name,
      tracks: s.tracks.map(adopt),
    }));
    adding.stems.push(...nested, stem);
    return newTrack(clip, { offset, stemId: stem.id });
  } catch (err) {
    opened.tracks.forEach((track) => void closeClip(track.clip.id));
    nestedStems.forEach((stem) => stem.tracks.forEach((track) => void closeClip(track.clip.id)));
    throw err;
  }
}

/**
 * Renders beats from a beats file and mixes them into one stem track. Each
 * of the file's tracks made from a picked beat becomes a track inside the
 * stem, where it sat in the file and mixed as it was; a picked beat no track
 * uses starts at the top. The stem starts where the earliest of them does,
 * that far past `offset`, so the beats keep their places relative to it.
 */
async function stemFromBeats(
  source: string,
  name: string,
  picked: SavedPattern[],
  fileTracks: BeatTrack[],
  offset: number,
  adding: Additions,
): Promise<Track> {
  if (picked.length === 0) throw new Error("Pick at least one beat to make a stem of");
  const members: Track[] = [];
  try {
    for (const saved of picked) {
      const entry = adoptPattern(saved, source, adding);
      const placed = fileTracks.filter((t) => t.patternId === saved.id);
      const label = `${entry.name} · ${entry.pattern.bpm} BPM`;
      if (placed.length === 0) {
        const clip = await runJob(`Rendering ${entry.name}`, (job) => renderPattern(entry.pattern, label, job));
        members.push(newTrack(clip, { patternId: entry.id }));
      }
      // Each track gets a clip of its own, even when tracks share a beat.
      for (const t of placed) {
        const clip = await runJob(`Rendering ${t.name || entry.name}`, (job) =>
          renderPattern(entry.pattern, t.name || label, job),
        );
        members.push({
          clip,
          gain: t.gain,
          muted: t.muted,
          soloed: t.soloed,
          inMaster: t.inMaster,
          offset: Math.max(0, t.offsetSecs),
          patternId: entry.id,
          fx: t.fx ?? undefined,
        });
      }
    }
    const start = Math.min(...members.map((track) => track.offset));
    members.forEach((track) => (track.offset -= start));
    const stemName = name.trim() || "Stem";
    const clip = await runJob(`Mixing ${stemName}`, (job) => renderMix(members, stemName, job));
    const stem: Stem = { id: newStemId(), name: stemName, tracks: members };
    adding.stems.push(stem);
    return newTrack(clip, { offset: offset + start, stemId: stem.id });
  } catch (err) {
    members.forEach((track) => void closeClip(track.clip.id));
    throw err;
  }
}

/**
 * Adds a track or a beat from another saved project, at the playhead (the
 * start of its bar in Beat mode). Returns the new clip's id, or null.
 */
export async function addFromProject(item: ProjectItem): Promise<number | null> {
  try {
    let offset = 0;
    try {
      const at = (await transportState()).positionSecs;
      const { mode, beat } = useBeat.getState();
      offset = mode === "beat" ? floorToBar(at, beat.bpm) : at;
    } catch {
      /* No engine; start of the session. */
    }

    const adding = noAdditions();
    let track: Track;
    if (item.kind === "track") {
      const loaded = await importProjectTrack(item.project, item.track.index);
      const entry = item.pattern && adoptPattern(item.pattern, item.project, adding);
      // A solo carried over would silence the rest of this session.
      track = { ...loaded, soloed: false, offset, patternId: entry?.id };
    } else if (item.kind === "stem") {
      track = await stemFromProject(item.project, offset, adding);
    } else if (item.kind === "beatsStem") {
      track = await stemFromBeats(item.project || "beats file", item.name, item.patterns, item.tracks, offset, adding);
    } else {
      const entry = adoptPattern(item.pattern, item.project, adding);
      const clip = await runJob(`Rendering ${entry.name}`, (job) =>
        renderPattern(entry.pattern, `${entry.name} · ${entry.pattern.bpm} BPM`, job),
      );
      track = newTrack(clip, { offset, patternId: entry.id });
    }
    commitAdditions(item.kind === "track" ? "Add track" : item.kind === "beat" ? "Add beat" : "Add stem", adding, [track]);
    set({ error: null });
    return track.clip.id;
  } catch (err) {
    fail(err);
    return null;
  }
}

// ----- Keeping the engine in step -----

/** The engine mirrors the track list, so publish the whole mix on any change. Returns a cleanup. */
export function syncMix(): () => void {
  const publish = (tracks: Track[]) =>
    setMix(tracks).catch(() => {
      /* A track was closed a moment ago; the next publish corrects it. */
    });
  setFxTempo(useBeat.getState().beat.bpm);
  void publish(get().tracks);
  const stopTracks = useSession.subscribe((state, prev) => {
    if (state.tracks !== prev.tracks) void publish(state.tracks);
  });
  // Ducking follows the tempo, so a new tempo is sent to every ducked track.
  const stopTempo = useBeat.subscribe((state, prev) => {
    if (state.beat.bpm === prev.beat.bpm) return;
    setFxTempo(state.beat.bpm);
    if (get().tracks.some((track) => (track.fx?.duck ?? 0) > 0)) void publish(get().tracks);
  });
  return () => {
    stopTracks();
    stopTempo();
  };
}
