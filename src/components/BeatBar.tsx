import { useState } from "react";

import { clampBpm, formatBarBeat, MAX_BPM, MIN_BPM, SNAP_OPTIONS } from "../lib/beat";
import type { Playhead } from "../lib/playhead";
import type { BeatSettings, SavedPattern, SnapDivision } from "../types";
import { TRANSITIONS } from "../lib/transition";
import { dbToGain, gainToDb } from "../lib/loudness";
import { loadSnapTick, setSnapTick } from "../lib/snapTick";
import { LoudnessMeter } from "./LoudnessMeter";
import { PlayheadText } from "./PlayheadText";

/** The master slider's range, in dB; its far left is silence. */
const MASTER_MIN_DB = -30;
const MASTER_MAX_DB = 12;

interface Props {
  settings: BeatSettings;
  playhead: Playhead;
  patterns: SavedPattern[];
  onChange: (changes: Partial<BeatSettings>) => void;
  onNewPattern: () => void;
  /** Opens the genre templates. */
  onTemplates: () => void;
  onOpenPattern: (id: string) => void;
  /** Opens the stem maker; missing while there are no tracks to make one of. */
  onMakeStem?: () => void;
  /** Adds a snare roll, riser, downlifter or impact around the playhead (by its id in `TRANSITIONS`). */
  onAddTransition: (id: string) => void;
  /** Whether the session has anything for the loudness meter to measure. */
  canMeasure: boolean;
}

/** Beat mode's toolbar: tempo, snap, the pattern maker, and the master bus. */
export function BeatBar({
  settings,
  playhead,
  patterns,
  onChange,
  onNewPattern,
  onTemplates,
  onOpenPattern,
  onMakeStem,
  onAddTransition,
  canMeasure,
}: Props) {
  // What is typed into the tempo field, until it is committed.
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  // The tick heard when a dragged beat snaps into place.
  const [tick, setTick] = useState(loadSnapTick);
  const toggleTick = () => {
    setSnapTick(!tick);
    setTick(!tick);
  };

  const commitBpm = () => {
    if (bpmDraft === null) return;
    const value = Number(bpmDraft);
    if (bpmDraft.trim() !== "" && Number.isFinite(value)) onChange({ bpm: clampBpm(value) });
    setBpmDraft(null);
  };

  const gainDb = gainToDb(settings.masterGain);

  return (
    <div className="beatbar">
      <label className="beatbar__field">
        <span className="beatbar__label">Tempo</span>
        <input
          type="number"
          className="beatbar__bpm"
          min={MIN_BPM}
          max={MAX_BPM}
          step={1}
          value={bpmDraft ?? String(settings.bpm)}
          onChange={(event) => setBpmDraft(event.target.value)}
          onBlur={commitBpm}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              setBpmDraft(null);
              event.currentTarget.blur();
            }
          }}
          aria-label="Tempo in beats per minute"
        />
        <span className="beatbar__unit">BPM</span>
      </label>

      <span className="beatbar__divider" aria-hidden="true" />

      <label className="beatbar__field">
        <span className="beatbar__label">Snap</span>
        <select
          value={settings.snap}
          onChange={(event) => onChange({ snap: event.target.value as SnapDivision })}
          aria-label="Snap to grid"
        >
          {SNAP_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className={`beatbar__tick${tick ? " beatbar__tick--on" : ""}`}
        onClick={toggleTick}
        aria-pressed={tick}
        title={tick ? "Snap sound on: a quiet tick when a dragged beat snaps into place. Click to turn it off" : "Snap sound off. Click to hear a quiet tick when a dragged beat snaps into place"}
        aria-label="Snap sound"
      >
        {tick ? "🔉" : "🔇"}
      </button>

      <span className="beatbar__divider" aria-hidden="true" />

      <span className="beatbar__position" title="Playhead in bar.beat.sixteenth">
        <PlayheadText playhead={playhead} format={(seconds) => formatBarBeat(seconds, settings.bpm)} />
      </span>

      <span className="beatbar__divider" aria-hidden="true" />

      <button type="button" className="beatbar__new" onClick={onNewPattern}>
        + New pattern
      </button>
      <button
        type="button"
        className="beatbar__new beatbar__templates"
        onClick={onTemplates}
        title="Start a whole song from a genre template: house, techno, trance, dubstep or drum & bass"
      >
        ★ Templates
      </button>

      {patterns.length > 0 && <span className="beatbar__divider" aria-hidden="true" />}
      {patterns.length > 0 && (
        <select
          value=""
          onChange={(event) => onOpenPattern(event.target.value)}
          title="Every pattern in this project"
          aria-label="Open a pattern from this project"
        >
          <option value="" disabled hidden>
            Patterns ({patterns.length})
          </option>
          {patterns.map(({ id, name, pattern }) => (
            <option key={id} value={id}>
              {name} · {pattern.bpm} BPM
            </option>
          ))}
        </select>
      )}

      <span className="beatbar__divider" aria-hidden="true" />

      <button
        type="button"
        className="beatbar__new beatbar__stem"
        onClick={onMakeStem}
        disabled={!onMakeStem}
        title="Mix several tracks down into one stem track, which you can open and change later"
      >
        ⧉ Make stem
      </button>

      <span className="beatbar__divider" aria-hidden="true" />

      <select
        value=""
        onChange={(event) => onAddTransition(event.target.value)}
        title="Add a snare roll or riser that builds into the playhead, or an impact or downlifter that lands on it. Put the playhead on the drop first."
        aria-label="Add a transition"
      >
        <option value="" disabled hidden>
          ⇗ Transitions
        </option>
        {TRANSITIONS.map(({ group, choices }) => (
          <optgroup key={group} label={group}>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>

      <div className="beatbar__spacer" />

      <span className="beatbar__divider" aria-hidden="true" />

      <label className="beatbar__field beatbar__master">
        <span className="beatbar__label">Master</span>
        <input
          type="range"
          min={MASTER_MIN_DB}
          max={MASTER_MAX_DB}
          step={0.1}
          value={Math.max(MASTER_MIN_DB, Math.min(MASTER_MAX_DB, gainDb))}
          onChange={(event) => {
            const db = Number(event.target.value);
            onChange({ masterGain: db <= MASTER_MIN_DB ? 0 : dbToGain(db) });
          }}
          onDoubleClick={() => onChange({ masterGain: 1 })}
          title="Master volume — double-click for 0 dB"
          aria-label="Master volume"
        />
        <span className="beatbar__unit beatbar__db">
          {Number.isFinite(gainDb) ? `${gainDb >= 0 ? "+" : ""}${gainDb.toFixed(1)} dB` : "−∞"}
        </span>
      </label>

      <span className="beatbar__divider" aria-hidden="true" />

      <label className="beatbar__check" title="Keeps the mix from clipping, in playback and in the master export">
        <input
          type="checkbox"
          checked={settings.limiter}
          onChange={(event) => onChange({ limiter: event.target.checked })}
        />
        Limiter
      </label>

      <span className="beatbar__divider" aria-hidden="true" />

      <LoudnessMeter settings={settings} canMeasure={canMeasure} onChange={onChange} />
    </div>
  );
}
