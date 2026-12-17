import { formatTime } from "../../lib/format";
import { isRunningInTauri } from "../../lib/tauri";
import { changeBeat, changeMode, openNewPattern, openSavedPattern, useBeat, useBeatSettings } from "../../state/beat";
import { setProjectDialog, show, toggle, useDialogs } from "../../state/dialogs";
import { redo, undo } from "../../state/editing";
import { useRedoLabel, useUndoLabel } from "../../state/history";
import { togglePlay, stopPlayback } from "../../state/playback";
import { closeEverything, quickSave } from "../../state/project";
import { addTransition, useCanSave, useDuration, useInsideStem, useSession } from "../../state/session";
import { transitionChoice } from "../../lib/transition";
import { shortcutLabel } from "../../state/shortcuts";
import { playhead, useTransport } from "../../state/transport";
import { fitAll, zoomBy } from "../../state/view";
import { BeatBar } from "../BeatBar";
import { ModeSwitch } from "../ModeSwitch";
import { SessionMenu } from "../SessionMenu";
import { PauseIcon, PlayIcon, StopIcon } from "../TransportBar";

/** The session's top bar: the menu, play and stop, zoom, the mode, and beat mode's tools. */
const addTransitionById = (id: string) => {
  const choice = transitionChoice(id);
  if (choice) void addTransition(choice);
};

export function SessionHeader() {
  const beat = useBeatSettings();
  const mode = useBeat((s) => s.mode);
  const patterns = useSession((s) => s.patterns);
  const trackCount = useSession((s) => s.tracks.length);
  const inMasterCount = useSession((s) => s.tracks.filter((t) => t.inMaster).length);
  const mixingStem = useSession((s) => s.mixingStem);
  const importing = useSession((s) => s.importing !== null);
  const projectName = useSession((s) => s.projectName);
  const insideStem = useInsideStem();
  const canSave = useCanSave();
  const duration = useDuration();
  const transport = useTransport((s) => s.state);
  const transportPanel = useDialogs((s) => s.transportPanel);
  const zoomPanel = useDialogs((s) => s.zoomPanel);
  const tunes = useDialogs((s) => s.tunes);
  const undoLabel = useUndoLabel();
  const redoLabel = useRedoLabel();

  return (
    <header className={`session__header${beat ? " session__header--beat" : ""}`}>
      <SessionMenu
        info={
          <>
            {!isRunningInTauri() && <strong className="session__title">zwaveEditor</strong>}
            <span className="session__meta">
              {projectName ? `${projectName} · ` : ""}
              {trackCount} {trackCount === 1 ? "track" : "tracks"} · {inMasterCount} in master ·{" "}
              {formatTime(duration, 2)}
              {transport.outputSampleRate > 0
                ? ` · output ${(transport.outputSampleRate / 1000).toFixed(1)} kHz`
                : ""}
            </span>
          </>
        }
        groups={[
          [
            {
              label: importing ? "Importing…" : "Add track…",
              onSelect: () => show("addTrack"),
              disabled: importing,
            },
            {
              label: "Open project…",
              shortcut: shortcutLabel("O"),
              onSelect: () => setProjectDialog("open"),
              disabled: insideStem,
              title: insideStem ? "Go back to the session to open a project" : undefined,
            },
            {
              label: "Save",
              shortcut: shortcutLabel("S"),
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
              shortcut: shortcutLabel("S", true),
              onSelect: () => setProjectDialog("save"),
              disabled: !canSave,
              title: insideStem ? "Go back to the session to save" : undefined,
            },
            {
              label: "Export…",
              shortcut: shortcutLabel("E"),
              onSelect: () => show("export"),
              disabled: inMasterCount === 0,
            },
          ],
          [
            {
              label: undoLabel ? `Undo ${undoLabel}` : "Undo",
              shortcut: shortcutLabel("Z"),
              onSelect: () => void undo(),
              disabled: !undoLabel,
            },
            {
              label: redoLabel ? `Redo ${redoLabel}` : "Redo",
              shortcut: shortcutLabel("Z", true),
              onSelect: () => void redo(),
              disabled: !redoLabel,
            },
          ],
          [
            {
              label: "Record & transport",
              onSelect: () => toggle("transportPanel"),
              checked: transportPanel,
              title: "Play, stop and record controls",
            },
            {
              label: "Zoom",
              onSelect: () => toggle("zoomPanel"),
              checked: zoomPanel,
              title: "Zoom in, out, or fit the whole session",
            },
            {
              label: "Quick tunes",
              onSelect: () => toggle("tunes"),
              checked: tunes,
            },
          ],
          [
            {
              label: "Close all",
              onSelect: closeEverything,
              disabled: insideStem || (trackCount === 0 && patterns.length === 0),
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
          disabled={!transport.ready || duration <= 0}
          title={transport.playing ? "Pause (space)" : "Play (space)"}
          aria-label={transport.playing ? "Pause" : "Play"}
        >
          {transport.playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          type="button"
          onClick={stopPlayback}
          disabled={!transport.ready}
          title="Stop and return to the start"
          aria-label="Stop"
        >
          <StopIcon />
        </button>
      </div>
      <span className="session__divider" aria-hidden="true" />
      <div className="session__history" role="group" aria-label="Undo and redo">
        <button
          type="button"
          onClick={() => void undo()}
          disabled={!undoLabel}
          title={undoLabel ? `Undo ${undoLabel} (${shortcutLabel("Z")})` : "Nothing to undo"}
          aria-label={undoLabel ? `Undo ${undoLabel}` : "Undo"}
        >
          ↶
        </button>
        <button
          type="button"
          onClick={() => void redo()}
          disabled={!redoLabel}
          title={redoLabel ? `Redo ${redoLabel} (${shortcutLabel("Z", true)})` : "Nothing to redo"}
          aria-label={redoLabel ? `Redo ${redoLabel}` : "Redo"}
        >
          ↷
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
      <ModeSwitch mode={mode} onChange={changeMode} />
      {beat && (
        <>
          <span className="session__divider" aria-hidden="true" />
          <BeatBar
            settings={beat}
            playhead={playhead}
            patterns={patterns}
            onChange={changeBeat}
            onNewPattern={openNewPattern}
            onTemplates={() => show("templates")}
            onOpenPattern={openSavedPattern}
            onMakeStem={trackCount > 0 && !mixingStem ? () => show("makeStem") : undefined}
            onAddTransition={addTransitionById}
            canMeasure={trackCount > 0}
          />
        </>
      )}
    </header>
  );
}
