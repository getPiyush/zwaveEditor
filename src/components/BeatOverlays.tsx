import {
  closeBeatGenerator,
  closePatternEditor,
  dismissVocalPrompt,
  openBeatGenerator,
  useBeat,
} from "../state/beat";
import { addGeneratedBeat, commitPattern, useSession } from "../state/session";
import { BeatGeneratorDialog } from "./BeatGeneratorDialog";
import { PatternDialog } from "./PatternDialog";

/** Beat mode's windows over the session: the vocal prompt, the beat generator and the pattern editor. */
export function BeatOverlays() {
  const mode = useBeat((s) => s.mode);
  if (mode !== "beat") return null;
  return (
    <>
      <VocalPrompt />
      <BeatGenerator />
      <PatternEditorDialog />
    </>
  );
}

/** A track just added, offered to the beat generator as a vocal. */
function VocalPrompt() {
  const clipId = useBeat((s) => s.vocalPrompt);
  const generatorOpen = useBeat((s) => s.beatGenClipId !== null);
  const track = useSession((s) => s.tracks.find((t) => t.clip.id === clipId));
  if (!track || generatorOpen) return null;
  return (
    <div className="beatgen-toast" role="status">
      <span>
        Added <strong>{track.clip.name}</strong>. If it's a vocal, the beat generator can build a beat around it.
      </span>
      <button
        type="button"
        className="btn btn--small btn--primary"
        onClick={() => openBeatGenerator(track.clip.id)}
      >
        ✦ Generate a beat
      </button>
      <button type="button" className="btn btn--small" onClick={dismissVocalPrompt}>
        Not now
      </button>
    </div>
  );
}

function BeatGenerator() {
  const clipId = useBeat((s) => s.beatGenClipId);
  const bpm = useBeat((s) => s.beat.bpm);
  const track = useSession((s) => s.tracks.find((t) => t.clip.id === clipId));
  if (!track) return null;
  return (
    <BeatGeneratorDialog track={track} sessionBpm={bpm} onAdd={addGeneratedBeat} onClose={closeBeatGenerator} />
  );
}

function PatternEditorDialog() {
  const editor = useBeat((s) => s.patternEditor);
  const bpm = useBeat((s) => s.beat.bpm);
  const opened = useSession((s) => s.patterns.find((p) => p.id === editor?.patternId));
  const tracks = useSession((s) => s.tracks);
  if (!editor) return null;

  const linked = opened ? tracks.filter((t) => t.patternId === opened.id) : [];
  let note: string | undefined;
  if (editor.updating) {
    const parts: string[] = [];
    if (linked.length > 1) {
      parts.push(`Updating re-renders all ${linked.length} tracks made from this pattern.`);
    }
    if (linked.some((t) => t.clip.version > 0)) {
      parts.push("Audio edits made to them since are replaced by the grid.");
    }
    note = parts.join(" ") || undefined;
  } else if (opened) {
    note = `Adds a track. If you change the grid it is kept as a new pattern, and ${opened.name} stays as it is.`;
  }

  return (
    <PatternDialog
      initial={editor.pattern}
      bpm={bpm}
      title={opened ? `${editor.updating ? "Edit " : ""}${opened.name}` : "New pattern"}
      isUpdate={editor.updating}
      note={note}
      onCommit={(pattern) => commitPattern(pattern, editor)}
      onClose={closePatternEditor}
    />
  );
}
