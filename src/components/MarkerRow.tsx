import { useState } from "react";

import { barSeconds, floorToBar } from "../lib/beat";
import { SECTION_NAMES, sectionColor, sections } from "../lib/markers";
import { timeToX, secondsPerPixel } from "../lib/waveform";
import type { BeatSettings, Marker, ViewRange } from "../types";

interface Props {
  markers: Marker[];
  view: ViewRange;
  width: number;
  /** Where the last section ends: the end of the session. */
  duration: number;
  /** Beat mode: markers snap to bar lines. */
  beat?: BeatSettings;
  onSeek: (seconds: number) => void;
  onChange: (id: string, changes: Partial<Pick<Marker, "name" | "startSecs">>) => void;
  onRemove: (id: string) => void;
}

/** Pixels a press must move before it is a drag rather than a click. */
const DRAG_THRESHOLD = 3;

/**
 * The song's sections, as coloured bands above the ruler, each headed by its
 * marker. Click a marker to jump there, drag it to move it (to the bar in
 * beat mode; Shift for anywhere), double-click to rename it.
 */
export function MarkerRow({ markers, view, width, duration, beat, onSeek, onChange, onRemove }: Props) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const place = (seconds: number, free: boolean) => {
    if (!beat || free || beat.snap === "off") return Math.max(0, seconds);
    // Sections start on bars, however fine the snap is set.
    const bar = barSeconds(beat.bpm);
    return Math.max(0, floorToBar(seconds + bar / 2, beat.bpm));
  };

  const startDrag = (marker: Marker, event: React.PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    const element = event.currentTarget;
    element.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const perPixel = secondsPerPixel(view, width);
    let dragged = false;
    const onMove = (move: PointerEvent) => {
      if (!dragged && Math.abs(move.clientX - startX) < DRAG_THRESHOLD) return;
      dragged = true;
      onChange(marker.id, { startSecs: place(marker.startSecs + (move.clientX - startX) * perPixel, move.shiftKey) });
    };
    const onUp = () => {
      if (!dragged) onSeek(marker.startSecs);
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", onUp);
    };
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
    element.addEventListener("pointercancel", onUp);
  };

  const commitName = (id: string) => {
    const name = draft.trim();
    if (name) onChange(id, { name });
    setRenaming(null);
  };

  const end = Math.max(duration, view.end);

  return (
    <div className="markers" style={{ width }}>
      {sections(markers, end).map(({ marker, end: sectionEnd }) => {
        const left = timeToX(marker.startSecs, view, width);
        const right = timeToX(sectionEnd, view, width);
        if (right < 0 || left > width) return null;
        const color = sectionColor(marker.name);
        return (
          <div
            key={marker.id}
            className="markers__section"
            style={{ left, width: Math.max(right - left, 2), borderColor: color, background: `${color}22` }}
          >
            {renaming === marker.id ? (
              <>
                <input
                  className="markers__input"
                  value={draft}
                  autoFocus
                  list="section-names"
                  onChange={(event) => setDraft(event.target.value)}
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={() => commitName(marker.id)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Enter") commitName(marker.id);
                    if (event.key === "Escape") setRenaming(null);
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                  aria-label="Section name"
                />
                <datalist id="section-names">
                  {SECTION_NAMES.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </>
            ) : (
              <span
                className="markers__flag"
                style={{ background: color }}
                onPointerDown={(event) => startDrag(marker, event)}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  setDraft(marker.name);
                  setRenaming(marker.id);
                }}
                title={`${marker.name}: click to jump here, drag to move, double-click to rename`}
              >
                {marker.name}
                <button
                  type="button"
                  className="markers__remove"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemove(marker.id);
                  }}
                  aria-label={`Remove the ${marker.name} marker`}
                  title="Remove this marker"
                >
                  ×
                </button>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
