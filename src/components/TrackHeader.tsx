import { useState } from "react";
import type { HTMLAttributes } from "react";

import { channelLayoutName, formatSampleRate, formatTime } from "../lib/format";
import { fxIsActive } from "../lib/fx";
import type { Track } from "../types";
import { TrackFxPanel } from "./TrackFxPanel";

interface Props {
  track: Track;
  colors: { peak: string; rms: string };
  index: number;
  /** Shows only the swatch, number and mute/solo, in a narrow strip. */
  collapsed: boolean;
  dragHandle: HTMLAttributes<HTMLElement>;
  onChange: (changes: Partial<Track>) => void;
  onRemove: () => void;
  onRename: (name: string) => void;
  /** Beat mode, for tracks made in the pattern editor. */
  onEditPattern?: () => void;
  /** Beat mode, for tracks made in the pattern editor: places the beat once more. */
  onDuplicateBeat?: () => void;
  /** Beat mode, for audio tracks: opens the beat generator on this one as the vocal. */
  onGenerateBeat?: () => void;
  /** For stem tracks: opens the stem to work on the tracks inside it. */
  onOpenStem?: () => void;
  /** Shows or hides the track's automation lane. */
  onToggleAutomation?: () => void;
  automationOpen?: boolean;
  /** Whether the track has any automation, so the button can say so. */
  automated?: boolean;
  /** Beat mode's tempo, so delay times can land on the grid. */
  bpm?: number;
  /** How many copies of the beat share this row; settings apply to them all. */
  copies?: number;
}

export function TrackHeader({
  track,
  colors,
  index,
  collapsed,
  dragHandle,
  onChange,
  onRemove,
  onRename,
  onEditPattern,
  onDuplicateBeat,
  onGenerateBeat,
  onOpenStem,
  onToggleAutomation,
  automationOpen = false,
  automated = false,
  bpm,
  copies = 1,
}: Props) {
  const { clip } = track;
  // The FX button, while its panel is open.
  const [fxAnchor, setFxAnchor] = useState<HTMLElement | null>(null);
  const fxOn = fxIsActive(track.fx);
  // What is typed into the start field, until it is committed.
  const [offsetDraft, setOffsetDraft] = useState<string | null>(null);

  const commitOffset = () => {
    if (offsetDraft === null) return;
    const seconds = Number(offsetDraft);
    if (offsetDraft.trim() !== "" && Number.isFinite(seconds)) {
      onChange({ offset: Math.max(0, seconds) });
    }
    setOffsetDraft(null);
  };

  // What is typed into the name field while renaming; null when not renaming.
  const [nameDraft, setNameDraft] = useState<string | null>(null);

  const commitName = () => {
    if (nameDraft === null) return;
    const name = nameDraft.trim();
    if (name !== "" && name !== clip.name) onRename(name);
    setNameDraft(null);
  };

  const muteSolo = (
    <>
      <button
        type="button"
        className={`toggle${track.muted ? " toggle--on toggle--mute" : ""}`}
        onClick={() => onChange({ muted: !track.muted })}
        title="Mute"
        aria-pressed={track.muted}
      >
        M
      </button>
      <button
        type="button"
        className={`toggle${track.soloed ? " toggle--on toggle--solo" : ""}`}
        onClick={() => onChange({ soloed: !track.soloed })}
        title="Solo"
        aria-pressed={track.soloed}
      >
        S
      </button>
      <button
        type="button"
        className={`toggle toggle--fx${fxOn ? " toggle--on toggle--fx-on" : ""}`}
        onClick={(event) => {
          const button = event.currentTarget;
          setFxAnchor((open) => (open ? null : button));
        }}
        title={fxOn ? "Effects: on — reverb, delay, wet and dry" : "Effects: reverb, delay, wet and dry"}
        aria-pressed={fxAnchor !== null}
        aria-label={`Effects for ${clip.name}`}
      >
        FX
      </button>
      {fxAnchor && (
        <TrackFxPanel
          name={clip.name}
          fx={track.fx}
          bpm={bpm}
          anchor={fxAnchor}
          onChange={(fx) => onChange({ fx })}
          onClose={() => setFxAnchor(null)}
        />
      )}
    </>
  );

  if (collapsed) {
    return (
      <div className="track__header track__header--collapsed" title={clip.name}>
        <button
          type="button"
          className="drag-handle track__number"
          title={`${index + 1}. ${clip.name} — drag to rearrange, or use ↑/↓`}
          aria-label={`Move ${clip.name}`}
          style={{ color: colors.peak }}
          {...dragHandle}
        >
          {index + 1}
        </button>
        {muteSolo}
      </div>
    );
  }

  return (
    <div className="track__header">
      <div className="track__title">
        <button
          type="button"
          className="drag-handle"
          title="Drag to rearrange, or use ↑/↓"
          aria-label={`Move ${clip.name}`}
          {...dragHandle}
        >
          ⠿
        </button>
        <input
          type="checkbox"
          className="track__include"
          checked={track.inMaster}
          onChange={(event) => onChange({ inMaster: event.target.checked })}
          title="Include in the master track and in exports"
          aria-label={`Include ${clip.name} in the master`}
        />
        <span className="track__swatch" style={{ background: colors.peak }} />
        {nameDraft !== null ? (
          <input
            type="text"
            className="track__name-input"
            value={nameDraft}
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setNameDraft(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") setNameDraft(null);
            }}
            aria-label={`New name for ${clip.name}`}
          />
        ) : (
          <>
            <span
              className="track__name"
              title={`${clip.path} — double-click to rename`}
              onDoubleClick={() => setNameDraft(clip.name)}
            >
              {index + 1}. {clip.name}
            </span>
            <button
              type="button"
              className="track__icon track__rename"
              onClick={() => setNameDraft(clip.name)}
              title="Rename this track"
              aria-label={`Rename ${clip.name}`}
            >
              ✎
            </button>
          </>
        )}
        {onEditPattern && (
          <button
            type="button"
            className="track__icon track__pattern"
            onClick={onEditPattern}
            title="Edit this pattern"
            aria-label={`Edit the pattern ${clip.name}`}
          >
            ▦
          </button>
        )}
        {onDuplicateBeat && (
          <button
            type="button"
            className="track__icon track__pattern"
            onClick={onDuplicateBeat}
            title="Add this beat again, right after it. Drag its bar in the lane to set the gap"
            aria-label={`Add ${clip.name} again`}
          >
            ⊕
          </button>
        )}
        {onGenerateBeat && (
          <button
            type="button"
            className="track__icon track__beatgen"
            onClick={onGenerateBeat}
            title="Generate a beat for this vocal"
            aria-label={`Generate a beat for ${clip.name}`}
          >
            ✦
          </button>
        )}
        {onToggleAutomation && (
          <button
            type="button"
            className={`track__icon track__automation${automated ? " track__automation--set" : ""}${
              automationOpen ? " track__automation--open" : ""
            }`}
            onClick={onToggleAutomation}
            title={automationOpen ? "Hide automation" : "Automate volume and filters over time"}
            aria-label={`Automation for ${clip.name}`}
            aria-pressed={automationOpen}
          >
            ∿
          </button>
        )}
        {onOpenStem && (
          <button
            type="button"
            className="track__icon track__stem"
            onClick={onOpenStem}
            title="Open this stem to change the tracks inside it"
            aria-label={`Open the stem ${clip.name}`}
          >
            ⧉
          </button>
        )}
        <button
          type="button"
          className="track__icon track__remove"
          onClick={onRemove}
          title={copies > 1 ? "Remove this copy (the one you last clicked on the row)" : "Remove track"}
          aria-label={`Remove ${clip.name}`}
        >
          ×
        </button>
      </div>

      <p className="track__meta">
        {formatTime(clip.durationSecs, 2)} · {formatSampleRate(clip.sampleRate)} ·{" "}
        {channelLayoutName(clip.channelCount)}
        {copies > 1 && (
          <>
            {" "}
            <span
              className="track__copies"
              title={`${copies} copies of this beat share the row. Volume, mute, solo and effects change them all; the name, start and × are for the copy you last clicked`}
            >
              ×{copies} copies
            </span>
          </>
        )}
      </p>

      <div className="track__controls">
        {muteSolo}
        <input
          type="range"
          className="track__gain"
          min={0}
          max={1.5}
          step={0.01}
          value={track.gain}
          onChange={(event) => onChange({ gain: Number(event.target.value) })}
          title={`Volume ${Math.round(track.gain * 100)}%`}
          aria-label={`Volume for ${clip.name}`}
        />
        <input
          type="number"
          className="track__offset"
          min={0}
          step={0.01}
          value={offsetDraft ?? String(Number(track.offset.toFixed(3)))}
          onChange={(event) => setOffsetDraft(event.target.value)}
          onBlur={commitOffset}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              setOffsetDraft(null);
              event.currentTarget.blur();
            }
          }}
          title={`Starts at ${formatTime(track.offset)} — ⌘/Ctrl + drag the waveform to move it`}
          aria-label={`Start time in seconds for ${clip.name}`}
        />
      </div>
    </div>
  );
}
