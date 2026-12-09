import { stopRecording } from "../../lib/api";
import { nextStemName, stemsUsedBy } from "../../lib/stem";
import { xToTime } from "../../lib/waveform";
import { useBeatSettings, usePatternDraftOpen } from "../../state/beat";
import { hide, setProjectDialog, setRemovingClipId, useDialogs } from "../../state/dialogs";
import {
  addFromProject,
  addTrack,
  dropTune,
  makeStem,
  repeatSelection,
  setSelection,
  useEditing,
} from "../../state/editing";
import {
  changeWorkspace,
  confirmCloseAll,
  closeWithoutSaving,
  confirmClose,
  discardRecovery,
  importedBeats,
  openedProject,
  restoreRecovery,
  savedAs,
  useWorkspace,
} from "../../state/project";
import {
  addRecording,
  browseForFiles,
  clipEdited,
  openPaths,
  removeTrack,
  snapshotOf,
  useDuration,
  useHasUnsavedWork,
  useInsideStem,
  useSession,
} from "../../state/session";
import { playhead } from "../../state/transport";
import { setTuneDrop, useView } from "../../state/view";
import type { TuneDrop } from "../../types";
import { AddTrackDialog } from "../AddTrackDialog";
import { AdjustWaveDialog } from "../AdjustWaveDialog";
import { ConfirmDialog } from "../ConfirmDialog";
import { ExportDialog } from "../ExportDialog";
import { ProjectDialog } from "../ProjectDialog";
import { RecordingDialog } from "../RecordingDialog";
import { RepeatDialog } from "../RepeatDialog";
import { StemDialog } from "../StemDialog";
import { TunesPanel } from "../TunesPanel";

/** Every dialog, panel and prompt the session can open. Each renders only while open. */
export function SessionDialogs() {
  return (
    <>
      <Tunes />
      <Project />
      <Export />
      <Recording />
      <AddTrack />
      <MakeStem />
      <Repeat />
      <AdjustWave />
      <RecoveryPrompt />
      <ClosePrompt />
      <RemoveTrackPrompt />
      <CloseAllPrompt />
    </>
  );
}

const browse = () => void browseForFiles();

/**
 * A tune let go over a track joins it, on whichever side of the track's middle
 * it was dropped; anywhere else in the editor it becomes a new track.
 */
function resolveTuneDrop(clientX: number, clientY: number): TuneDrop | null {
  const hit = document.elementFromPoint(clientX, clientY);
  if (!hit || hit.closest(".tunes-panel")) return null;

  const row = hit.closest<HTMLElement>("[data-clip-id]");
  const track = row && useSession.getState().tracks.find((t) => t.clip.id === Number(row.dataset.clipId));
  if (!row || !track) return { kind: "new" };

  const joined = { clipId: track.clip.id, trackName: track.clip.name };
  const lane = row.querySelector(".track__lane")?.getBoundingClientRect();
  // Over the header there is no position to read, so the tune goes on the end.
  if (!lane || clientX < lane.left) return { kind: "after", ...joined };
  const time = xToTime(clientX - lane.left, useView.getState().view, lane.width);
  const middle = track.offset + track.clip.durationSecs / 2;
  return { kind: time < middle ? "before" : "after", ...joined };
}

function Tunes() {
  const open = useDialogs((s) => s.tunes);
  const workspace = useWorkspace((s) => s.workspace);
  if (!open) return null;
  return (
    <TunesPanel
      workspace={workspace}
      onWorkspaceChange={changeWorkspace}
      onClose={() => hide("tunes")}
      resolveDrop={resolveTuneDrop}
      onDragTarget={setTuneDrop}
      onDrop={(tune, target) => void dropTune(tune.path, target)}
    />
  );
}

function Project() {
  const mode = useDialogs((s) => s.projectDialog);
  const workspace = useWorkspace((s) => s.workspace);
  const tracks = useSession((s) => s.tracks);
  const patterns = useSession((s) => s.patterns);
  const stems = useSession((s) => s.stems);
  const projectName = useSession((s) => s.projectName);
  if (!mode) return null;
  return (
    <ProjectDialog
      mode={mode}
      tracks={tracks}
      patterns={patterns}
      stems={stemsUsedBy(tracks, stems)}
      currentName={projectName}
      workspace={workspace}
      onWorkspaceChange={changeWorkspace}
      onSaved={(name) => savedAs(name, snapshotOf({ tracks, patterns, stems }))}
      onOpened={openedProject}
      onImported={importedBeats}
      onClose={() => setProjectDialog(null)}
    />
  );
}

function Export() {
  const open = useDialogs((s) => s.export);
  const tracks = useSession((s) => s.tracks);
  const beat = useBeatSettings();
  if (!open) return null;
  return (
    <ExportDialog
      tracks={tracks}
      master={beat ? { gain: beat.masterGain, limiter: beat.limiter } : undefined}
      onClose={() => hide("export")}
    />
  );
}

function Recording() {
  const open = useDialogs((s) => s.recording);
  if (!open) return null;
  return (
    <RecordingDialog
      onClose={() => hide("recording")}
      onStop={async () => {
        addRecording(await stopRecording());
        setSelection(null);
      }}
    />
  );
}

function AddTrack() {
  const open = useDialogs((s) => s.addTrack);
  const clipboard = useEditing((s) => s.clipboard);
  const duration = useDuration();
  const importing = useSession((s) => s.importing !== null);
  const projectName = useSession((s) => s.projectName);
  const stems = useSession((s) => s.stems);
  const beat = useBeatSettings();
  if (!open) return null;
  return (
    <AddTrackDialog
      clipboard={clipboard}
      playhead={playhead}
      defaultSeconds={duration > 0 ? duration : 10}
      isImporting={importing}
      onBlank={(seconds) => addTrack({ kind: "blank", seconds })}
      onClipboard={() => addTrack({ kind: "clipboard" })}
      onFile={browse}
      onTune={(tune) => void openPaths([tune.path])}
      currentProject={projectName}
      beatMode={!!beat}
      onProject={addFromProject}
      defaultStemName={nextStemName(stems)}
      onBeats={async (source, picked, stemName, fileTracks) => {
        if (stemName !== null) {
          await addFromProject({ kind: "beatsStem", project: source, name: stemName, patterns: picked, tracks: fileTracks });
          return;
        }
        // One at a time, so names and kept patterns settle before the next.
        for (const pattern of picked) {
          await addFromProject({ kind: "beat", project: source || "beats file", pattern });
        }
      }}
      onClose={() => hide("addTrack")}
    />
  );
}

function MakeStem() {
  const open = useDialogs((s) => s.makeStem);
  const tracks = useSession((s) => s.tracks);
  const stems = useSession((s) => s.stems);
  const activeClipId = useEditing((s) => s.activeClipId);
  if (!open) return null;
  return (
    <StemDialog
      tracks={tracks}
      initialIds={activeClipId !== null ? [activeClipId] : []}
      defaultName={nextStemName(stems)}
      onMake={makeStem}
      onClose={() => hide("makeStem")}
    />
  );
}

function Repeat() {
  const open = useDialogs((s) => s.repeat);
  const selection = useEditing((s) => s.selection);
  if (!open || !selection) return null;
  return <RepeatDialog selection={selection} onRepeat={repeatSelection} onClose={() => hide("repeat")} />;
}

function AdjustWave() {
  const open = useDialogs((s) => s.adjustWave);
  const selection = useEditing((s) => s.selection);
  if (!open || !selection) return null;
  return <AdjustWaveDialog selection={selection} onClipUpdated={clipEdited} onClose={() => hide("adjustWave")} />;
}

/** When an autosave was made, in words. */
function describeSavedAt(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function RecoveryPrompt() {
  const recovery = useDialogs((s) => s.recovery);
  const hasTracks = useSession((s) => s.tracks.length > 0);
  if (recovery === null || recovery === "checking") return null;
  return (
    <ConfirmDialog
      title="Restore unsaved work?"
      message={`${recovery.projectName ? `Changes to "${recovery.projectName}"` : "A session"} (${
        recovery.trackCount
      } track${recovery.trackCount === 1 ? "" : "s"}) weren't saved when zwaveEditor last closed. The last autosave is from ${describeSavedAt(
        recovery.savedAt,
      )}.${hasTracks ? " Restoring replaces the tracks open now." : ""}`}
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
  );
}

function ClosePrompt() {
  const open = useDialogs((s) => s.closePrompt);
  const insideStem = useInsideStem();
  const hasUnsavedWork = useHasUnsavedWork();
  const projectName = useSession((s) => s.projectName);
  const patternDraftOpen = usePatternDraftOpen();
  if (!open) return null;
  return (
    <ConfirmDialog
      title={insideStem ? "Close without saving?" : hasUnsavedWork ? "Save before closing?" : "Close zwaveEditor?"}
      message={[
        insideStem &&
          "You are inside a stem. Go back to the session to save the project; closing now loses any changes since it was last saved.",
        hasUnsavedWork &&
          !insideStem &&
          `${projectName ? `Your changes to "${projectName}"` : "This session"} ${
            projectName ? "aren't" : "isn't"
          } saved, and will be lost if you close without saving.`,
        patternDraftOpen && "The pattern open in the editor hasn't been added to the session, so it won't be kept.",
      ]
        .filter(Boolean)
        .join(" ")}
      confirmText={hasUnsavedWork && !insideStem ? "Save…" : "Close anyway"}
      cancelText="Keep editing"
      isDangerous={!hasUnsavedWork || insideStem}
      onTop={true}
      secondaryText={hasUnsavedWork && !insideStem ? "Don't save" : undefined}
      onSecondary={closeWithoutSaving}
      onConfirm={confirmClose}
      onCancel={() => hide("closePrompt")}
    />
  );
}

function RemoveTrackPrompt() {
  const clipId = useDialogs((s) => s.removingClipId);
  const track = useSession((s) => s.tracks.find((t) => t.clip.id === clipId));
  const stemSize = useSession((s) => s.stems.find((stem) => stem.id === track?.stemId)?.tracks.length ?? 0);
  if (!track) return null;
  return (
    <ConfirmDialog
      title="Delete this track?"
      message={`"${track.clip.name}" and any edits made to it will be removed from the session. This cannot be undone.${
        track.patternId ? " Its pattern stays in the Patterns menu." : ""
      }${track.stemId ? ` It is a stem, so the ${stemSize} tracks inside it go too.` : ""}`}
      confirmText="Delete track"
      cancelText="Keep track"
      isDangerous={true}
      clearBackdrop={true}
      onConfirm={() => {
        setRemovingClipId(null);
        removeTrack(track.clip.id);
      }}
      onCancel={() => setRemovingClipId(null)}
    />
  );
}

function CloseAllPrompt() {
  const open = useDialogs((s) => s.confirmCloseAll);
  const trackCount = useSession((s) => s.tracks.length);
  const patternCount = useSession((s) => s.patterns.length);
  if (!open) return null;
  return (
    <ConfirmDialog
      title="Close all tracks?"
      message={`You have ${trackCount} track${trackCount !== 1 ? "s" : ""} open. This will close all of them${
        patternCount > 0
          ? ` and clear the ${patternCount} pattern${patternCount !== 1 ? "s" : ""} in this project, unless saved`
          : ""
      }. This action cannot be undone.`}
      confirmText="Close all"
      cancelText="Keep open"
      isDangerous={true}
      onConfirm={confirmCloseAll}
      onCancel={() => hide("confirmCloseAll")}
    />
  );
}
