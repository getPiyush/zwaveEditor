import { formatTime } from "../../lib/format";
import { usePlayhead } from "../../lib/playhead";
import { show } from "../../state/dialogs";
import {
  applyEdit,
  copy,
  fillerGapOf,
  paste,
  pastePoint,
  reverseSelection,
  setFiller,
  setFillerGapDraft,
  setSelection,
  useActiveTrack,
  useEditing,
  useSelectedTrack,
} from "../../state/editing";
import { useSession } from "../../state/session";
import { playhead } from "../../state/transport";
import type { Track } from "../../types";

/**
 * The bar under the transport: what to do with the selection, or where the
 * clipboard would paste. With neither, a hint holds its place so the timeline
 * never shifts under a drag when a selection appears or clears.
 */
export function EditBar() {
  const selection = useEditing((s) => s.selection);
  const clipboard = useEditing((s) => s.clipboard);
  const selectedTrack = useSelectedTrack();
  const activeTrack = useActiveTrack();
  const hasTracks = useSession((s) => s.tracks.length > 0);

  if (selection && selectedTrack) {
    return (
      <div className="editbar">
        <span className="editbar__range">
          <strong>{selectedTrack.clip.name}</strong> {formatTime(selection.start)} –{" "}
          {formatTime(selection.end)}
          <span className="editbar__length">({formatTime(selection.end - selection.start)})</span>
        </span>
        <div className="editbar__actions">
          <button type="button" onClick={() => void copy(false)}>
            Copy
          </button>
          <button type="button" onClick={() => void copy(true)}>
            Cut
          </button>
          {clipboard !== null && <FillerControls />}
          <button type="button" onClick={() => void paste()} disabled={clipboard === null}>
            Paste
          </button>
          <button type="button" onClick={() => void applyEdit("delete")}>
            Delete selection
          </button>
          <button type="button" onClick={() => void applyEdit("crop")}>
            Crop to selection
          </button>
          <button type="button" onClick={() => show("repeat")}>
            Repeat…
          </button>
          <button type="button" onClick={() => void reverseSelection()} title="Play the selection backwards">
            Reverse
          </button>
          <button type="button" onClick={() => show("slice")} title="Cut the selection into slices and make a pattern that plays them">
            Slice…
          </button>
          <button type="button" onClick={() => show("adjustWave")} title="Volume, pitch, time-stretch, fit to tempo, fades and voice">
            Adjust…
          </button>
          <button type="button" onClick={() => setSelection(null)}>
            Clear
          </button>
        </div>
      </div>
    );
  }

  if (!selection && clipboard !== null && activeTrack) {
    return (
      <div className="editbar">
        <span className="editbar__range">
          <strong>{activeTrack.clip.name}</strong> clipboard {formatTime(clipboard)} → at{" "}
          <PastePointText track={activeTrack} />
        </span>
        <div className="editbar__actions">
          <FillerControls />
          <button type="button" onClick={() => void paste()}>
            Paste at playhead
          </button>
        </div>
      </div>
    );
  }

  if (!hasTracks) return null;
  return (
    <div className="editbar editbar--idle">
      <span className="editbar__range">
        Drag across a track to select · or click a point, then ←/→ to select (shift for bigger steps)
      </span>
    </div>
  );
}

/** Blank filler: paste past a track's end, and extra silence ahead of every paste. */
function FillerControls() {
  const filler = useEditing((s) => s.filler);
  const fillerGapDraft = useEditing((s) => s.fillerGapDraft);
  return (
    <span className="editbar__filler">
      <label title="Paste past a track's end, filling the gap with silence">
        <input type="checkbox" checked={filler} onChange={(event) => setFiller(event.target.checked)} />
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
}

/**
 * Where a paste at the playhead would land. It follows the playhead, so it
 * subscribes on its own rather than re-rendering the bar.
 */
function PastePointText({ track }: { track: Track }) {
  const filler = useEditing((s) => s.filler);
  const fillerGap = useEditing(fillerGapOf);
  const at = pastePoint(track, usePlayhead(playhead), filler);
  // Silence a paste at the playhead would lay down ahead of the clipboard.
  const silence = fillerGap + Math.max(at - track.clip.durationSecs, 0);
  return (
    <>
      {formatTime(at)}
      {silence > 0 && <span className="editbar__length">(after {formatTime(silence)} of silence)</span>}
    </>
  );
}
