import { snapTime } from "../lib/beat";
import { loopAround, loopLength, regionBetween, type LoopRegion } from "../lib/loop";
import { secondsPerPixel, timeToX } from "../lib/waveform";
import type { BeatSettings, Marker, ViewRange } from "../types";

interface Props {
  region: LoopRegion | null;
  enabled: boolean;
  view: ViewRange;
  width: number;
  duration: number;
  markers: Marker[];
  /** Beat mode: the loop's ends snap to the grid. */
  beat?: BeatSettings;
  /** A new loop, switched on; null removes it. */
  onChange: (region: LoopRegion | null) => void;
  /** The loop moved or resized, left on or off as it was. */
  onMove: (region: LoopRegion) => void;
  onToggle: () => void;
}

/** Pixels a press must move before it is a drag rather than a click. */
const DRAG_THRESHOLD = 3;
/** How close to an end of the loop a press grabs that end, in pixels. */
const EDGE_PX = 6;

type Grab = "start" | "end" | "body";

/**
 * The loop strip under the ruler. Drag across it to mark a loop, drag the
 * loop to move it or its ends to resize it, click it to switch looping on or
 * off, and double-click empty space to loop the section or bar there.
 */
export function LoopRow({ region, enabled, view, width, duration, markers, beat, onChange, onMove, onToggle }: Props) {
  const timeAt = (element: HTMLElement, clientX: number) => {
    const rect = element.getBoundingClientRect();
    return Math.max(0, view.start + (clientX - rect.left) * secondsPerPixel(view, width));
  };

  /** Follows a press until it is let go: `onDrag` on each move past the threshold, `onClick` if it never got there. */
  const follow = (
    event: React.PointerEvent<HTMLElement>,
    onDrag: (move: PointerEvent) => void,
    onClick?: () => void,
  ) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    const element = event.currentTarget;
    element.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    let dragged = false;
    const onMove = (move: PointerEvent) => {
      if (!dragged && Math.abs(move.clientX - startX) < DRAG_THRESHOLD) return;
      dragged = true;
      onDrag(move);
    };
    const onUp = () => {
      if (!dragged) onClick?.();
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", onUp);
    };
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
    element.addEventListener("pointercancel", onUp);
  };

  const strip = (event: React.PointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const anchor = timeAt(element, event.clientX);
    follow(event, (move) => onChange(regionBetween(anchor, timeAt(element, move.clientX), beat, move.shiftKey)));
  };

  const grabLoop = (event: React.PointerEvent<HTMLDivElement>, loop: LoopRegion) => {
    const strip = event.currentTarget.parentElement!;
    const rect = event.currentTarget.getBoundingClientRect();
    const grab: Grab =
      event.clientX - rect.left <= EDGE_PX ? "start" : rect.right - event.clientX <= EDGE_PX ? "end" : "body";
    const from = timeAt(strip, event.clientX);
    follow(
      event,
      (move) => {
        const now = timeAt(strip, move.clientX);
        if (grab === "body") {
          const length = loop.end - loop.start;
          const raw = Math.max(0, loop.start + now - from);
          const start = beat && !move.shiftKey ? snapTime(raw, beat) : raw;
          onMove({ start, end: start + length });
        } else {
          onMove(regionBetween(grab === "start" ? loop.end : loop.start, now, beat, move.shiftKey));
        }
      },
      onToggle,
    );
  };

  const left = region ? timeToX(region.start, view, width) : 0;
  const right = region ? timeToX(region.end, view, width) : 0;
  const visible = region && right >= 0 && left <= width;

  return (
    <div
      className="loop"
      style={{ width }}
      onPointerDown={strip}
      onDoubleClick={(event) => {
        const around = loopAround(timeAt(event.currentTarget, event.clientX), markers, Math.max(duration, view.end), beat);
        if (around) onChange(around);
      }}
      title="Drag to mark a loop (Shift: off the grid). Double-click to loop the section or bar there."
    >
      {region && visible && (
        <div
          className={`loop__region${enabled ? " loop__region--on" : ""}`}
          style={{ left, width: Math.max(right - left, 4) }}
          onPointerDown={(event) => grabLoop(event, region)}
          onDoubleClick={(event) => event.stopPropagation()}
          title={`${enabled ? "Looping" : "Loop off"}: ${loopLength(region, beat)}. Click to switch ${
            enabled ? "off" : "on"
          } (L), drag to move, drag an end to resize.`}
        >
          <span className="loop__label">
            ⟳ {loopLength(region, beat)}
          </span>
          <button
            type="button"
            className="loop__clear"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onChange(null);
            }}
            aria-label="Remove the loop"
            title="Remove the loop"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
