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
  setMix,
  transportPause,
  transportSeek,
  transportState,
  undoEdit,
} from "../lib/api";
import { floorToBar, newPatternId, samePattern } from "../lib/beat";
import { mixKey, newStemId, stemFamily, stemsUsedBy } from "../lib/stem";
import { moveItem } from "../lib/useReorder";
import { trackEnd } from "../lib/waveform";
import type {
  BeatTrack,
  ClipInfo,
  NewTrackSource,
  OpenedProject,
  Pattern,
  ProjectItem,
  SavedPattern,
  Selection,
  Stem,
  Track,
} from "../types";
import { offerAsVocal, useBeat, changeBeat, type PatternEditor } from "./beat";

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
export function sessionSnapshot(tracks: Track[], patterns: SavedPattern[], stems: Stem[]): string {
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

export const EMPTY_SESSION = sessionSnapshot([], [], []);

export const useSession = create<SessionState>(() => ({
  tracks: [],
  patterns: [],
  stems: [],
  stemTrail: [],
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
let snapshotCache: { tracks: Track[]; patterns: SavedPattern[]; stems: Stem[]; value: string } | null =
  null;

export function snapshotOf(state: Pick<SessionState, "tracks" | "patterns" | "stems">): string {
  const c = snapshotCache;
  if (c && c.tracks === state.tracks && c.patterns === state.patterns && c.stems === state.stems) {
    return c.value;
  }
  const value = sessionSnapshot(state.tracks, state.patterns, state.stems);
  snapshotCache = { tracks: state.tracks, patterns: state.patterns, stems: state.stems, value };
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

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function setError(error: string | null) {
  set({ error });
}

function newTrack(clip: ClipInfo, extra: Partial<Track> = {}): Track {
  return { clip, gain: 1, muted: false, soloed: false, inMaster: true, offset: 0, ...extra };
}

function setTracks(update: (current: Track[]) => Track[]) {
  set({ tracks: update(get().tracks) });
}

function replaceClip(clip: ClipInfo) {
  setTracks((current) => current.map((track) => (track.clip.id === clip.id ? { ...track, clip } : track)));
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

/** Runs a clip-changing command, swapping the new clip in. Returns whether it worked. */
async function clipCommand(run: () => Promise<ClipInfo>): Promise<boolean> {
  try {
    replaceClip(await run());
    set({ error: null });
    return true;
  } catch (err) {
    set({ error: message(err) });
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
      imported.push(newTrack(await importAudio(path)));
    } catch (err) {
      failures.push(`${name}: ${message(err)}`);
    }
  }

  // One state update for the batch, so the mix is published once.
  if (imported.length > 0) setTracks((current) => [...current, ...imported]);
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
    set({ error: message(err) });
  }
}

// ----- Editing clips -----

/** Applies a destructive edit. Returns whether it went through. */
export function editSelection(kind: "delete" | "crop", selection: Selection) {
  const edit = kind === "delete" ? deleteRange : cropRange;
  return clipCommand(() => edit(selection.clipId, selection.start, selection.end));
}

/** Copies a selection. Returns the clipboard's length, or null if it failed. */
export async function copySelection(selection: Selection): Promise<number | null> {
  try {
    const length = await copyRange(selection.clipId, selection.start, selection.end);
    set({ error: null });
    return length;
  } catch (err) {
    set({ error: message(err) });
    return null;
  }
}

/** Pastes over a range of a track, or inserts when the range is empty. */
export function pasteInto(target: Selection, silence: number) {
  return clipCommand(() => pasteRange(target.clipId, target.start, target.end, silence));
}

export function undoTrack(clipId: number) {
  return clipCommand(() => undoEdit(clipId));
}

export function renameTrack(clipId: number, name: string) {
  void clipCommand(() => renameClip(clipId, name));
}

/** Joins a whole file onto a track, before or after what is there. */
export function insertFile(clipId: number, path: string, atEnd: boolean) {
  return clipCommand(() => insertAudioFile(clipId, path, atEnd));
}

/** Puts a clip edited elsewhere (a dialog, say) back on its track. */
export function clipEdited(clip: ClipInfo) {
  replaceClip(clip);
}

// ----- Tracks -----

export function changeTrack(clipId: number, changes: Partial<Track>) {
  setTracks((current) =>
    current.map((track) => (track.clip.id === clipId ? { ...track, ...changes } : track)),
  );
}

/** Forgets a stem and every stem inside it, closing their tracks' clips. */
function dropStem(id: string) {
  const { stems } = get();
  const family = stemFamily(id, stems);
  stems.forEach((stem) => {
    if (family.has(stem.id)) stem.tracks.forEach((track) => void closeClip(track.clip.id));
  });
  set({ stems: stems.filter((stem) => !family.has(stem.id)) });
}

export function removeTrack(clipId: number) {
  const removed = get().tracks.find((track) => track.clip.id === clipId);
  setTracks((current) => current.filter((track) => track.clip.id !== clipId));
  void closeClip(clipId);
  if (removed?.stemId) dropStem(removed.stemId);
}

export function reorderTracks(from: number, slot: number) {
  setTracks((current) => moveItem(current, from, slot));
}

export function addRecording(clip: ClipInfo) {
  setTracks((current) => [...current, newTrack(clip)]);
  offerAsVocal(clip.id);
}

/** Adds a blank track, or one holding the clipboard. Returns its id, or null. */
export async function addNewTrack(source: NewTrackSource, offset: number): Promise<number | null> {
  try {
    const clip =
      source.kind === "blank"
        ? await newBlankClip(source.seconds, `Blank ${(blankCount += 1)}`)
        : await newClipFromClipboard(`Copied ${(copiedCount += 1)}`);
    setTracks((current) => [...current, newTrack(clip, { offset })]);
    set({ error: null });
    return clip.id;
  } catch (err) {
    set({ error: message(err) });
    return null;
  }
}

// ----- The whole session -----

/** Closes every clip the session holds: this level, the levels above, and all stems. */
function closeEverything() {
  const { tracks, stemTrail, stems } = get();
  const ids = new Set<number>();
  const add = (list: Track[]) => list.forEach((track) => ids.add(track.clip.id));
  add(tracks);
  stemTrail.forEach((level) => add(level.parentTracks));
  stems.forEach((stem) => add(stem.tracks));
  ids.forEach((id) => void closeClip(id));
  set({ stems: [], stemTrail: [] });
}

export function closeAll() {
  closeEverything();
  set({ tracks: [], patterns: [], error: null, projectName: null });
}

/** Swaps the whole session for an opened project's tracks, patterns and stems. */
export function replaceSession(opened: OpenedProject) {
  closeEverything();
  set({ tracks: opened.tracks, patterns: opened.patterns, stems: opened.stems ?? [], error: null });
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
      linked.map((t) => renderPattern(pattern, t.clip.name.replace(/\d+(\.\d+)? BPM$/, `${pattern.bpm} BPM`))),
    );
    set({ patterns: get().patterns.map((p) => (p.id === saved.id ? { ...p, pattern } : p)) });
    setTracks((current) =>
      current.map((t) => {
        const index = linked.findIndex((l) => l.clip.id === t.clip.id);
        return index < 0 ? t : { ...t, clip: clips[index] };
      }),
    );
    linked.forEach((t) => void closeClip(t.clip.id));
    return;
  }

  const entry: SavedPattern =
    saved && samePattern(saved.pattern, pattern)
      ? saved
      : { id: newPatternId(), name: `Beat ${get().patterns.length + 1}`, pattern };

  const clip = await renderPattern(pattern, `${entry.name} · ${pattern.bpm} BPM`);

  if (entry !== saved) set({ patterns: [...get().patterns, entry] });

  // New patterns land at the start of the session-grid bar the playhead is in.
  let offset = 0;
  try {
    offset = floorToBar((await transportState()).positionSecs, useBeat.getState().beat.bpm);
  } catch {
    /* No engine; start of the session. */
  }
  setTracks((current) => [...current, newTrack(clip, { offset, patternId: entry.id })]);
}

/**
 * Makes a pattern from another project one of this session's. An identical
 * one already here is reused; otherwise it gets a fresh id, and the project's
 * name if its own is taken.
 */
function adoptPattern(saved: SavedPattern, project: string): SavedPattern {
  const { patterns } = get();
  const existing = patterns.find((p) => samePattern(p.pattern, saved.pattern));
  if (existing) return existing;
  const taken = new Set(patterns.map((p) => p.name));
  let name = taken.has(saved.name) ? `${saved.name} (${project})` : saved.name;
  for (let n = 2; taken.has(name); n++) name = `${saved.name} (${project} ${n})`;
  const entry = { id: newPatternId(), name, pattern: saved.pattern };
  set({ patterns: [...patterns, entry] });
  return entry;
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
  const clip = await renderPattern(beat.pattern, beat.name);
  set({ patterns: [...get().patterns, entry] });
  setTracks((current) => [...current, newTrack(clip, { offset: Math.max(0, beat.offset), patternId: entry.id })]);
  if (beat.setTempo) changeBeat({ bpm: beat.pattern.bpm });
  set({ error: null });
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
    const clip = await renderMix(members, stemName);
    const stem: Stem = { id: newStemId(), name: stemName, tracks: members };
    const track = newTrack(clip, { offset: start, stemId: stem.id });
    set({ stems: [...get().stems, stem] });
    setTracks((current) => {
      const first = current.findIndex((t) => clipIds.includes(t.clip.id));
      const kept = current.filter((t) => !clipIds.includes(t.clip.id));
      const at = current.slice(0, Math.max(first, 0)).filter((t) => !clipIds.includes(t.clip.id)).length;
      return [...kept.slice(0, at), track, ...kept.slice(at)];
    });
    set({ error: null });
    return clip.id;
  } catch (err) {
    set({ error: message(err) });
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
  stemBusy = true;
  set({ mixingStem: true });
  // Old clips are closed only once every level has been mixed, and new ones
  // are closed again if any level fails, so a failure changes nothing.
  const replaced: number[] = [];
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
        replaced.push(level.clipId);
        all = all.filter((stem) => stem.id !== level.stemId);
      } else {
        if (mixKey(current) !== level.enteredKey) {
          const clip = await renderMix(current, stemTrack.clip.name);
          rendered.push(clip.id);
          replaced.push(level.clipId);
          parent = parent.map((t) => (t.clip.id === level.clipId ? { ...t, clip } : t));
        }
        const members = current;
        all = all.map((stem) =>
          stem.id === level.stemId ? { ...stem, name: stemTrack.clip.name, tracks: members } : stem,
        );
      }
      at += stemTrack?.offset ?? 0;
      current = parent;
      trail = trail.slice(0, -1);
    }
    replaced.forEach((id) => void closeClip(id));
    set({ stems: all, stemTrail: trail, tracks: current, error: null });
    void transportSeek(at).catch(() => {});
  } catch (err) {
    rendered.forEach((id) => void closeClip(id));
    set({ error: message(err) });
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
async function stemFromProject(project: string, offset: number): Promise<Track> {
  const opened = await openProject(project);
  const nestedStems = opened.stems ?? [];
  try {
    if (opened.tracks.length === 0) throw new Error(`${project} has no tracks to make a stem of`);
    const stemIds = new Map(nestedStems.map((stem) => [stem.id, newStemId()]));
    const kept = new Map(opened.patterns.map((p) => [p.id, p]));
    const adopt = (track: Track): Track => {
      const saved = track.patternId ? kept.get(track.patternId) : undefined;
      return {
        ...track,
        patternId: saved ? adoptPattern(saved, project).id : undefined,
        stemId: track.stemId ? stemIds.get(track.stemId) : undefined,
      };
    };
    const members = opened.tracks.map(adopt);
    const clip = await renderMix(members, project);
    const stem: Stem = { id: newStemId(), name: project, tracks: members };
    const nested = nestedStems.map((s) => ({
      id: stemIds.get(s.id)!,
      name: s.name,
      tracks: s.tracks.map(adopt),
    }));
    set({ stems: [...get().stems, ...nested, stem] });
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
): Promise<Track> {
  if (picked.length === 0) throw new Error("Pick at least one beat to make a stem of");
  const members: Track[] = [];
  try {
    for (const saved of picked) {
      const entry = adoptPattern(saved, source);
      const placed = fileTracks.filter((t) => t.patternId === saved.id);
      const label = `${entry.name} · ${entry.pattern.bpm} BPM`;
      if (placed.length === 0) {
        const clip = await renderPattern(entry.pattern, label);
        members.push(newTrack(clip, { patternId: entry.id }));
      }
      // Each track gets a clip of its own, even when tracks share a beat.
      for (const t of placed) {
        const clip = await renderPattern(entry.pattern, t.name || label);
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
    const clip = await renderMix(members, stemName);
    const stem: Stem = { id: newStemId(), name: stemName, tracks: members };
    set({ stems: [...get().stems, stem] });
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

    let track: Track;
    if (item.kind === "track") {
      const loaded = await importProjectTrack(item.project, item.track.index);
      const entry = item.pattern && adoptPattern(item.pattern, item.project);
      // A solo carried over would silence the rest of this session.
      track = { ...loaded, soloed: false, offset, patternId: entry?.id };
    } else if (item.kind === "stem") {
      track = await stemFromProject(item.project, offset);
    } else if (item.kind === "beatsStem") {
      track = await stemFromBeats(item.project || "beats file", item.name, item.patterns, item.tracks, offset);
    } else {
      const entry = adoptPattern(item.pattern, item.project);
      const clip = await renderPattern(entry.pattern, `${entry.name} · ${entry.pattern.bpm} BPM`);
      track = newTrack(clip, { offset, patternId: entry.id });
    }
    setTracks((current) => [...current, track]);
    set({ error: null });
    return track.clip.id;
  } catch (err) {
    set({ error: message(err) });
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
  void publish(get().tracks);
  return useSession.subscribe((state, prev) => {
    if (state.tracks !== prev.tracks) void publish(state.tracks);
  });
}
