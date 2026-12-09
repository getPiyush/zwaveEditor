import { formatTime } from "../../lib/format";
import { useDialogs } from "../../state/dialogs";
import { useEditing } from "../../state/editing";
import { playhead } from "../../state/transport";
import { useView } from "../../state/view";
import { PlayheadText } from "../PlayheadText";

/** The bottom bar: playhead, pointer and selection times, messages, and a reminder of the gestures. */
export function StatusBar() {
  const hoverTime = useView((s) => s.hoverTime);
  const selection = useEditing((s) => s.selection);
  const notice = useDialogs((s) => s.notice);

  return (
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
      {notice && (
        <span className="statusbar__notice" role="status">
          {notice}
        </span>
      )}
      <span className="statusbar__hint">
        drag or click + ←/→ to select · ⌘/Ctrl + C / X / V copy, cut, paste · ⌘/Ctrl + drag move track ·
        space play/pause · ⌘/Ctrl + scroll zoom · shift + scroll pan
      </span>
    </footer>
  );
}
