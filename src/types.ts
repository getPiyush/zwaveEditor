// Types the UI and Rust exchange are generated from the Rust structs by ts-rs
// (src/bindings, refreshed by `cargo test` in src-tauri), so the two sides
// can't drift. What follows them here is the UI's own.
import type { AutomationLane } from "./bindings/AutomationLane";
import type { AutomationParam } from "./bindings/AutomationParam";
import type { AutomationPoint } from "./bindings/AutomationPoint";
import type { BeatTrack } from "./bindings/BeatTrack";
import type { BeatsFile } from "./bindings/BeatsFile";
import type { BitDepth } from "./bindings/BitDepth";
import type { Chord } from "./bindings/Chord";
import type { ClipInfo } from "./bindings/ClipInfo";
import type { ExportFormat } from "./bindings/ExportFormat";
import type { ImportedBeats } from "./bindings/ImportedBeats";
import type { InputDeviceInfo } from "./bindings/InputDeviceInfo";
import type { Marker } from "./bindings/Marker";
import type { MasterBus } from "./bindings/MasterBus";
import type { OpenedProject } from "./bindings/OpenedProject";
import type { OpenedStem } from "./bindings/OpenedStem";
import type { OpenedTrack } from "./bindings/OpenedTrack";
import type { Pattern } from "./bindings/Pattern";
import type { PatternRow } from "./bindings/PatternRow";
import type { PatternSection } from "./bindings/PatternSection";
import type { PeakData } from "./bindings/PeakData";
import type { Phrase } from "./bindings/Phrase";
import type { PreviewState } from "./bindings/PreviewState";
import type { ProjectContents } from "./bindings/ProjectContents";
import type { ProjectSummary } from "./bindings/ProjectSummary";
import type { ProjectTrackSummary } from "./bindings/ProjectTrackSummary";
import type { RecordedSample } from "./bindings/RecordedSample";
import type { RecordingSource } from "./bindings/RecordingSource";
import type { RowSound } from "./bindings/RowSound";
import type { SavedPattern } from "./bindings/SavedPattern";
import type { SynthPatch } from "./bindings/SynthPatch";
import type { SynthVoice } from "./bindings/SynthVoice";
import type { SynthWave } from "./bindings/SynthWave";
import type { TrackFx } from "./bindings/TrackFx";
import type { EqSettings } from "./bindings/EqSettings";
import type { DriveSettings } from "./bindings/DriveSettings";
import type { DriveMode } from "./bindings/DriveMode";
import type { CompSettings } from "./bindings/CompSettings";
import type { StepDivision } from "./bindings/StepDivision";
import type { GainMatch } from "./bindings/GainMatch";
import type { LoudnessReading } from "./bindings/LoudnessReading";
import type { LoudnessReport } from "./bindings/LoudnessReport";
import type { TransportState } from "./bindings/TransportState";
import type { TuneInfo } from "./bindings/TuneInfo";
import type { VocalAnalysis } from "./bindings/VocalAnalysis";
import type { VocalPreview } from "./bindings/VocalPreview";
import type { WorkspaceInfo } from "./bindings/WorkspaceInfo";

export type {
  AutomationLane,
  AutomationParam,
  AutomationPoint,
  BeatTrack,
  BeatsFile,
  BitDepth,
  Chord,
  ClipInfo,
  ExportFormat,
  ImportedBeats,
  InputDeviceInfo,
  Marker,
  MasterBus,
  OpenedProject,
  OpenedStem,
  OpenedTrack,
  Pattern,
  PatternRow,
  PatternSection,
  StepDivision,
  PeakData,
  Phrase,
  PreviewState,
  ProjectContents,
  ProjectSummary,
  ProjectTrackSummary,
  RecordedSample,
  RecordingSource,
  RowSound,
  SavedPattern,
  SynthPatch,
  SynthVoice,
  SynthWave,
  TrackFx,
  EqSettings,
  DriveSettings,
  DriveMode,
  CompSettings,
  GainMatch,
  LoudnessReading,
  LoudnessReport,
  TransportState,
  TuneInfo,
  VocalAnalysis,
  VocalPreview,
  WorkspaceInfo,
};

/**
 * One track in the session: a clip, how it is mixed, and where it sits. The
 * same shape a project hands back when it opens (`OpenedTrack`).
 */
export type Track = OpenedTrack;

/**
 * A stem: tracks mixed down into one track, which then plays, moves and mixes
 * like any other. Its tracks are kept, so it can be opened and changed, and
 * one of them may be a stem itself. Offsets run from the start of the stem.
 */
export type Stem = OpenedStem;

/** A range selected on one track, in seconds from the start of the clip. */
/** What a track made from scratch starts out holding. */
export type NewTrackSource = { kind: "blank"; seconds: number } | { kind: "clipboard" };

export interface Selection {
  clipId: number;
  start: number;
  end: number;
}

/** The visible slice of the session timeline, in seconds. */
export interface ViewRange {
  start: number;
  end: number;
}

/** Where a tune dragged out of the panel would land. */
export type TuneDrop =
  | { kind: "new" }
  | { kind: "before" | "after"; clipId: number; trackName: string };

/** Editor is the original app; Beat adds tempo, grid, master bus and patterns. */
export type AppMode = "editor" | "beat";

export type SnapDivision = "off" | "bar" | "beat" | "eighth" | "sixteenth";

export interface BeatSettings {
  bpm: number;
  snap: SnapDivision;
  masterGain: number;
  limiter: boolean;
}

/** One thing taken from another project: a track's audio, or a beat to render. */
export type ProjectItem =
  | { kind: "track"; project: string; track: ProjectTrackSummary; pattern?: SavedPattern }
  | { kind: "beat"; project: string; pattern: SavedPattern }
  | { kind: "stem"; project: string }
  /** Beats from a beats file, each rendered and all mixed down into one stem track named `name`. */
  | {
      kind: "beatsStem";
      project: string;
      name: string;
      patterns: SavedPattern[];
      /** The file's tracks, to place the beats where they were. */
      tracks: BeatTrack[];
    };

// ---------- Beat generator ----------

