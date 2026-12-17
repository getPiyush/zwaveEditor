import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";

import type { MenuItemState } from "../bindings/MenuItemState";
import type { ProjectTrackSetting } from "../bindings/ProjectTrackSetting";
import type { StemSetting } from "../bindings/StemSetting";
import type { TrackSetting } from "../bindings/TrackSetting";
import type { TransitionKind } from "../bindings/TransitionKind";
import type { RecoveryInfo } from "../bindings/RecoveryInfo";
import type { VoiceChain } from "../bindings/VoiceChain";
import { withTempo } from "./fx";
import type { ErrorKind } from "../bindings/ErrorKind";
import { CommandError, isErrorData } from "./errors";
import { isRunningInTauri } from "./tauri";

export type { ErrorKind, MenuItemState, RecoveryInfo, VoiceChain };
export { CommandError, errorKind } from "./errors";

/** Calls a Rust command; a failure rejects with a `CommandError`. */
async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await tauriInvoke<T>(command, args);
  } catch (err) {
    if (isErrorData(err)) throw new CommandError(err.kind, err.message);
    throw err;
  }
}


import type {
  ClipInfo,
  ExportFormat,
  InputDeviceInfo,
  LoudnessReading,
  LoudnessReport,
  MasterBus,
  Pattern,
  PeakData,
  PreviewState,
  BeatsFile,
  ImportedBeats,
  OpenedProject,
  ProjectContents,
  ProjectSummary,
  RecordedSample,
  RecordingSource,
  SavedPattern,
  Stem,
  Track,
  TransportState,
  TuneInfo,
  VocalAnalysis,
  VocalPreview,
  WorkspaceInfo,
  Marker,
} from "../types";

/**
 * Containers symphonia can decode. Kept in one place so the file dialog, the
 * drop handler and the UI copy never drift apart.
 */
export const SUPPORTED_EXTENSIONS = [
  "wav",
  "wave",
  "mp3",
  "flac",
  "ogg",
  "oga",
  "m4a",
  "mp4",
  "aac",
  "alac",
  "aiff",
  "aif",
  "caf",
  "mkv",
  "webm",
];

export function isSupportedFile(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return SUPPORTED_EXTENSIONS.includes(ext);
}

/** Opens the native file picker. Returns every file the user chose. */
export async function pickAudioFiles(): Promise<string[]> {
  const selected = await open({
    multiple: true,
    directory: false,
    filters: [{ name: "Audio", extensions: SUPPORTED_EXTENSIONS }],
  });
  if (Array.isArray(selected)) return selected;
  return typeof selected === "string" ? [selected] : [];
}

/**
 * Long commands take an optional `job`: an id from `runJob`, under which they
 * report progress and can be cancelled. A cancelled one fails with "cancelled".
 */
export function importAudio(path: string, job?: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("import_audio", { path, job: job ?? null });
}

export function getPeaks(
  clipId: number,
  startFrame: number,
  endFrame: number,
  width: number,
): Promise<PeakData> {
  return invoke<PeakData>("get_peaks", {
    clipId,
    startFrame: Math.max(0, Math.floor(startFrame)),
    endFrame: Math.max(0, Math.ceil(endFrame)),
    width: Math.max(1, Math.round(width)),
  });
}

/** Files passed on the command line, if the app was launched with any. */
export function takeStartupFiles(): Promise<string[]> {
  return invoke<string[]>("take_startup_files");
}

export function closeClip(clipId: number): Promise<void> {
  return invoke("close_clip", { clipId });
}

/**
 * Resolves the staged track list into what the engine should actually hear.
 * A track is silent if it is muted, left out of the master, or another track
 * is soloed.
 */
function mixSettings(tracks: Track[]): TrackSetting[] {
  const anySoloed = tracks.some((track) => track.soloed);
  return tracks.map((track) => ({
    clipId: track.clip.id,
    gain: track.gain,
    muted: track.muted || !track.inMaster || (anySoloed && !track.soloed),
    offsetSecs: track.offset,
    fx: withTempo(track.fx),
  }));
}

/** Mixes tracks down into a new clip, for a stem's track. */
export function renderMix(tracks: Track[], name: string, job?: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("render_mix", { tracks: mixSettings(tracks), name, job: job ?? null });
}

export function setMix(tracks: Track[]): Promise<void> {
  return invoke("set_mix", { tracks: mixSettings(tracks) });
}

export function deleteRange(clipId: number, start: number, end: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("delete_range", { clipId, startSecs: start, endSecs: end });
}

export function cropRange(clipId: number, start: number, end: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("crop_range", { clipId, startSecs: start, endSecs: end });
}

/** Copies a range to the clipboard, which lives in Rust. Returns its length in seconds. */
export function copyRange(clipId: number, start: number, end: number): Promise<number> {
  return invoke<number>("copy_range", { clipId, startSecs: start, endSecs: end });
}

/**
 * Replaces a range with the clipboard; pass `start === end` to insert.
 * `silence` seconds of blank filler go in just before the pasted audio.
 */
export function pasteRange(
  clipId: number,
  start: number,
  end: number,
  silence = 0,
): Promise<ClipInfo> {
  return invoke<ClipInfo>("paste_range", {
    clipId,
    startSecs: start,
    endSecs: end,
    silenceSecs: silence,
  });
}

/** Opens a new clip of `seconds` of silence, for a blank track. */
export function newBlankClip(seconds: number, name: string): Promise<ClipInfo> {
  return invoke<ClipInfo>("new_blank_clip", { seconds, name });
}

/** Opens what is on the clipboard as a new clip of its own. */
export function newClipFromClipboard(name: string): Promise<ClipInfo> {
  return invoke<ClipInfo>("new_clip_from_clipboard", { name });
}

/** Renames a clip; projects save tracks under this name. */
export function renameClip(clipId: number, name: string): Promise<ClipInfo> {
  return invoke<ClipInfo>("rename_clip", { clipId, name });
}

export function undoEdit(clipId: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("undo_edit", { clipId });
}

/** Puts back the version of a clip the last undo took away. */
export function redoEdit(clipId: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("redo_edit", { clipId });
}

/** Asks where to save a single file. Returns null if the user cancelled. */
export async function pickSavePath(
  defaultName: string,
  filter: { name: string; extension: string } = { name: "WAV audio", extension: "wav" },
): Promise<string | null> {
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name: filter.name, extensions: [filter.extension] }],
  });
  return path ?? null;
}

/** Asks for a folder. Returns null if the user cancelled. */
export async function pickDirectory(): Promise<string | null> {
  const directory = await open({ directory: true, multiple: false });
  return typeof directory === "string" ? directory : null;
}

/** Writes each selected track to its own file. Returns the paths written. */
export function exportTracks(
  clipIds: number[],
  directory: string,
  format: ExportFormat,
  job?: number,
): Promise<string[]> {
  return invoke<string[]>("export_tracks", { clipIds, directory, format, job: job ?? null });
}

/** Mixes the selected tracks down to one stereo file. */
export function exportMaster(
  tracks: Track[],
  path: string,
  format: ExportFormat,
  master?: MasterBus,
  job?: number,
): Promise<string> {
  return invoke<string>("export_master", {
    tracks: mixSettings(tracks),
    path,
    format,
    master: master ?? null,
    job: job ?? null,
  });
}

/** Plays from the playhead; with `until`, stops there, as when playing a selection. */
export function transportPlay(until?: number): Promise<void> {
  return invoke("transport_play", { until: until ?? null });
}

export function transportPause(): Promise<void> {
  return invoke("transport_pause");
}

export function transportSeek(seconds: number): Promise<void> {
  return invoke("transport_seek", { seconds });
}

/** Sets the stretch playback loops round, or null for no loop. */
export function transportSetLoop(region: { start: number; end: number } | null): Promise<void> {
  return invoke("transport_set_loop", { start: region?.start ?? null, end: region?.end ?? null });
}

export function transportState(): Promise<TransportState> {
  return invoke<TransportState>("transport_state");
}

export function probeInputDevice(source: RecordingSource = "microphone"): Promise<InputDeviceInfo> {
  return invoke<InputDeviceInfo>("probe_input_device", { source });
}

/** Starts a take from the microphone, or from what the computer plays. */
export function startRecording(source: RecordingSource = "microphone"): Promise<void> {
  return invoke("start_recording", { source });
}

export function stopRecording(): Promise<ClipInfo> {
  return invoke<ClipInfo>("stop_recording");
}

/** Ends a take and keeps it in the workspace as a sound for pattern rows. */
export function stopRecordingAsSample(): Promise<RecordedSample> {
  return invoke<RecordedSample>("stop_recording_as_sample");
}

/** Ends a take and throws it away. */
export function cancelRecording(): Promise<void> {
  return invoke("cancel_recording");
}

export function repeatRange(
  clipId: number,
  start: number,
  end: number,
  count: number,
): Promise<ClipInfo> {
  return invoke<ClipInfo>("repeat_range", {
    clipId,
    startSecs: start,
    endSecs: end,
    count,
  });
}

export function fillRange(
  clipId: number,
  fillStart: number,
  fillEnd: number,
  sourceStart: number,
  sourceEnd: number,
): Promise<ClipInfo> {
  return invoke<ClipInfo>("fill_range", {
    clipId,
    fillStartSecs: fillStart,
    fillEndSecs: fillEnd,
    sourceStartSecs: sourceStart,
    sourceEndSecs: sourceEnd,
  });
}

export function adjustVolume(
  clipId: number,
  start: number,
  end: number,
  gain: number,
): Promise<ClipInfo> {
  return invoke<ClipInfo>("adjust_volume", {
    clipId,
    startSecs: start,
    endSecs: end,
    gain,
  });
}

/** The one-click "Enhance voice" settings. */
export const VOICE_PRESET: VoiceChain = {
  highPassHz: 80,
  denoise: 0.6,
  deEss: 0.5,
  clarityDb: 3,
  level: true,
};

export function enhanceVoice(
  clipId: number,
  start: number,
  end: number,
  chain: VoiceChain,
  job?: number,
): Promise<ClipInfo> {
  return invoke<ClipInfo>("enhance_voice", { clipId, startSecs: start, endSecs: end, chain, job: job ?? null });
}

export function fadeIn(clipId: number, start: number, end: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("fade_in", { clipId, startSecs: start, endSecs: end });
}

export function fadeOut(clipId: number, start: number, end: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("fade_out", { clipId, startSecs: start, endSecs: end });
}

export function adjustPitch(
  clipId: number,
  start: number,
  end: number,
  factor: number,
): Promise<ClipInfo> {
  return invoke<ClipInfo>("adjust_pitch", {
    clipId,
    startSecs: start,
    endSecs: end,
    factor,
  });
}

export function adjustTime(
  clipId: number,
  start: number,
  end: number,
  factor: number,
): Promise<ClipInfo> {
  return invoke<ClipInfo>("adjust_time", {
    clipId,
    startSecs: start,
    endSecs: end,
    factor,
  });
}

/** Makes the range `factor` times as long, keeping its pitch. */
export function stretchRange(clipId: number, start: number, end: number, factor: number, job?: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("stretch_range", { clipId, startSecs: start, endSecs: end, factor, job: job ?? null });
}

/** Moves the range's pitch by `semitones`, keeping its length. */
export function shiftPitch(clipId: number, start: number, end: number, semitones: number, job?: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("shift_pitch", { clipId, startSecs: start, endSecs: end, semitones, job: job ?? null });
}

/** Where the hits in the range start, in seconds from its start; the first is always 0. */
export function detectOnsets(clipId: number, start: number, end: number, sensitivity: number): Promise<number[]> {
  return invoke<number[]>("detect_onsets", { clipId, startSecs: start, endSecs: end, sensitivity });
}

/** Saves the range as a sound file pattern rows can play. */
export function saveRangeAsSample(clipId: number, start: number, end: number, name: string): Promise<RecordedSample> {
  return invoke<RecordedSample>("save_range_as_sample", { clipId, startSecs: start, endSecs: end, name });
}

export function reverseRange(clipId: number, start: number, end: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("reverse_range", { clipId, startSecs: start, endSecs: end });
}

export function invertRange(clipId: number, start: number, end: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("invert_range", { clipId, startSecs: start, endSecs: end });
}

/** Joins a whole audio file onto a clip, before its start or after its end. */
export function insertAudioFile(clipId: number, path: string, atEnd: boolean, job?: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("insert_audio_file", { clipId, path, atEnd, job: job ?? null });
}

export function getWorkspace(): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>("get_workspace");
}

/** Points the workspace at a folder; pass null to go back to the default. */
export function setWorkspace(path: string | null): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>("set_workspace", { path });
}

export function listTunes(): Promise<TuneInfo[]> {
  return invoke<TuneInfo[]>("list_tunes");
}

/** Copies files into the workspace's tunes folder. Returns the whole library. */
export function addTunes(paths: string[]): Promise<{ tunes: TuneInfo[]; failures: string[] }> {
  return invoke("add_tunes", { paths });
}

/** Deletes a tune from the tunes folder. Returns what is left. */
export function removeTune(name: string): Promise<TuneInfo[]> {
  return invoke<TuneInfo[]>("remove_tune", { name });
}

/** Plays a tune, resuming it if it is the one that was paused. */
export function previewPlay(name: string): Promise<void> {
  return invoke("preview_play", { name });
}

/** Plays one track of a saved project in the preview player. */
export function previewProjectTrack(name: string, index: number): Promise<void> {
  return invoke("preview_project_track", { name, index });
}

/** The preview name `previewProjectTrack` plays under, to match `PreviewState.name`. */
export function projectPreviewKey(name: string, index: number): string {
  return `project/${name}/${index}`;
}

export function previewPause(): Promise<void> {
  return invoke("preview_pause");
}

export function previewState(): Promise<PreviewState> {
  return invoke<PreviewState>("preview_state");
}

/** Tracks as the backend stages them for a project. */
function stagedTracks(list: Track[]): ProjectTrackSetting[] {
  return list.map((track) => ({
    clipId: track.clip.id,
    gain: track.gain,
    muted: track.muted,
    soloed: track.soloed,
    inMaster: track.inMaster,
    offsetSecs: track.offset,
    patternId: track.patternId,
    fx: track.fx ?? null,
    stemId: track.stemId ?? null,
  }));
}

function stagedStems(stems: Stem[]): StemSetting[] {
  return stems.map((stem) => ({ id: stem.id, name: stem.name, tracks: stagedTracks(stem.tracks) }));
}

/** Saves the session into the workspace. Returns the project's folder. */
export function saveProject(
  name: string,
  tracks: Track[],
  patterns: SavedPattern[],
  stems: Stem[] = [],
  markers: Marker[] = [],
  job?: number,
): Promise<string> {
  return invoke<string>("save_project", {
    name,
    tracks: stagedTracks(tracks),
    patterns,
    stems: stagedStems(stems),
    markers,
    job: job ?? null,
  });
}

/**
 * Autosaves the session to the workspace's recovery folder. Audio that hasn't
 * changed since the last autosave isn't written again.
 */
export function autosaveSession(
  projectName: string | null,
  tracks: Track[],
  patterns: SavedPattern[],
  stems: Stem[] = [],
  markers: Marker[] = [],
): Promise<void> {
  return invoke("autosave_session", {
    projectName,
    tracks: stagedTracks(tracks),
    patterns,
    stems: stagedStems(stems),
    markers,
  });
}

export function recoveryInfo(): Promise<RecoveryInfo | null> {
  return invoke<RecoveryInfo | null>("recovery_info");
}

/** Opens the autosave like `openProject`. It stays on disk until replaced or cleared. */
export function openRecovery(): Promise<OpenedProject> {
  return invoke<OpenedProject>("open_recovery");
}

/** Throws the autosave away, once its work is saved or discarded. */
export function clearRecovery(): Promise<void> {
  return invoke("clear_recovery");
}

export function listProjects(): Promise<ProjectSummary[]> {
  return invoke<ProjectSummary[]>("list_projects");
}

/** Loads a project's tracks as new clips, and its patterns, ready to replace the session. */
export function openProject(name: string, job?: number): Promise<OpenedProject> {
  return invoke<OpenedProject>("open_project", { name, job: job ?? null });
}

/** Lists a project's tracks and patterns, without loading any audio. */
export function projectContents(name: string): Promise<ProjectContents> {
  return invoke<ProjectContents>("project_contents", { name });
}

/** Loads one track of a saved project as a new clip, staged as it was saved. */
export function importProjectTrack(name: string, index: number): Promise<Track> {
  return invoke<Track>("import_project_track", { name, index });
}

/**
 * Writes the session's beats to a JSON file: every pattern, and the tracks
 * made from them, without any audio. Tracks of plain audio are left out.
 */
export function exportBeats(
  path: string,
  name: string,
  tracks: Track[],
  patterns: SavedPattern[],
): Promise<void> {
  return invoke("export_beats", {
    path,
    name,
    tracks: tracks
      .filter((track) => track.patternId !== undefined)
      .map((track) => ({
        name: track.clip.name,
        patternId: track.patternId,
        gain: track.gain,
        muted: track.muted,
        soloed: track.soloed,
        inMaster: track.inMaster,
        offsetSecs: track.offset,
        fx: track.fx ?? null,
      })),
    patterns,
  });
}

/** Asks for a beats file to import. Returns null if the user cancelled. */
export async function pickBeatsFile(): Promise<string | null> {
  const path = await open({
    multiple: false,
    filters: [{ name: "zwaveEditor beats", extensions: ["json"] }],
  });
  return typeof path === "string" ? path : null;
}

/** Reads a beats file's patterns without rendering them, to pick beats from. */
export function readBeats(path: string): Promise<BeatsFile> {
  return invoke<BeatsFile>("read_beats", { path });
}

/** Reads a beats file and renders its tracks, ready to replace the session. */
export function importBeats(path: string): Promise<ImportedBeats> {
  return invoke<ImportedBeats>("import_beats", { path });
}

/**
 * Asks whether the window may close, on every attempt: true lets it, false keeps
 * it open. Returns a function that stops listening.
 */
export function onWindowClose(mayClose: () => boolean): () => void {
  // Outside Tauri there is no window to ask, and getCurrentWindow() throws.
  if (!isRunningInTauri()) return () => {};
  let stopped = false;
  let unlisten: (() => void) | undefined;
  getCurrentWindow()
    .onCloseRequested((event) => {
      if (!mayClose()) event.preventDefault();
    })
    .then((fn) => {
      if (stopped) fn();
      else unlisten = fn;
    })
    .catch(() => {
      /* Not running inside Tauri. */
    });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Closes the window for good, without asking `onWindowClose` again. */
export function closeWindow(): Promise<void> {
  return getCurrentWindow().destroy();
}

/** The loudness of what is playing, as the audio callback last measured it. */
export function transportMeter(): Promise<LoudnessReading> {
  return invoke<LoudnessReading>("transport_meter");
}

/** Starts the live integrated loudness, range and peaks over. */
export function transportResetMeter(): Promise<void> {
  return invoke("transport_reset_meter");
}

/**
 * Measures the whole master mix as the master export would write it. With a
 * `target` in LUFS, also finds the master gain that reaches it.
 */
export function measureLoudness(
  tracks: Track[],
  master: MasterBus,
  target?: number,
  job?: number,
): Promise<LoudnessReport> {
  return invoke<LoudnessReport>("measure_loudness", {
    tracks: mixSettings(tracks),
    master,
    target: target ?? null,
    job: job ?? null,
  });
}

/** Gain and limiter on the summed mix. Unity gain with no limiter is the original sound. */
export function setMaster(master: MasterBus): Promise<void> {
  return invoke("set_master", { master });
}

/** Renders a step pattern into a new clip on the Rust side. */
export function renderPattern(pattern: Pattern, name: string, job?: number): Promise<ClipInfo> {
  return invoke<ClipInfo>("render_pattern", { pattern, name, job: job ?? null });
}

/** Renders a snare roll, riser, downlifter or impact at a tempo into a new clip. */
export function renderTransition(kind: TransitionKind, bars: number, bpm: number, name: string): Promise<ClipInfo> {
  return invoke<ClipInfo>("render_transition", { kind, bars, bpm, name });
}

/** Loops a pattern on its own, outside the timeline. Call again to update it in place. */
export function previewPattern(pattern: Pattern): Promise<void> {
  return invoke("preview_pattern", { pattern });
}

/** Silences the pattern loop started by `previewPattern`. */
export function stopPatternPreview(): Promise<void> {
  return invoke("stop_pattern_preview");
}

/** Reads a vocal track for the beat generator: tempo, bar grid, accents, key, chords and lines. */
export function analyzeVocal(clipId: number): Promise<VocalAnalysis> {
  return invoke<VocalAnalysis>("analyze_vocal", { clipId });
}

/**
 * Loops a generated beat like `previewPattern`, with a stretch of the vocal
 * mixed under it when `vocal` is given. Call again to swap the loop.
 */
export function previewBeatWithVocal(pattern: Pattern, vocal: VocalPreview | null): Promise<void> {
  return invoke("preview_beat_with_vocal", { pattern, vocal });
}

export function updateMenu(items: MenuItemState[]): Promise<void> {
  return invoke("update_menu", { items });
}

/**
 * Calls `onChoose` with the id of each native menu item chosen. Returns a
 * function that stops listening. Outside Tauri there is no menu.
 */
export function onMenuCommand(onChoose: (id: string) => void): () => void {
  if (!isRunningInTauri()) return () => {};
  let stopped = false;
  let unlisten: (() => void) | undefined;
  listen<string>("menu", (event) => onChoose(event.payload))
    .then((fn) => {
      if (stopped) fn();
      else unlisten = fn;
    })
    .catch(() => {
      /* No event bridge. */
    });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Stops a long command started under `job`. It fails with "cancelled", having changed nothing. */
export function cancelJob(job: number): Promise<void> {
  return invoke("cancel_job", { job });
}

/** Calls `onProgress` as long commands report how far they have got. Returns a function that stops listening. */
export function onJobProgress(onProgress: (job: number, fraction: number) => void): () => void {
  if (!isRunningInTauri()) return () => {};
  let stopped = false;
  let unlisten: (() => void) | undefined;
  listen<{ job: number; fraction: number }>("job-progress", (event) =>
    onProgress(event.payload.job, event.payload.fraction),
  )
    .then((fn) => {
      if (stopped) fn();
      else unlisten = fn;
    })
    .catch(() => {
      /* No event bridge. */
    });
  return () => {
    stopped = true;
    unlisten?.();
  };
}
