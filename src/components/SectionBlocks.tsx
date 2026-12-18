import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

import {
  canRemoveSection,
  lengthOf,
  removeSection,
  resizeSection,
  resizeSectionStart,
  sameSections,
  sectionStarts,
  shiftSection,
  toggleSection,
} from "../lib/sections";
import { playSnapTick } from "../lib/snapTick";
import type { PatternSection } from "../types";

export type PatternLength = { bars: number; sections?: PatternSection[] };

interface Props {
  /** The stretches as they stand. */
  sections: PatternSection[];
  /** Pixels a bar. Held still while a drag is under way. */
  scale: number;
  /** Where bar 0 sits, in pixels from the container's left. */
  left?: number;
  maxBars: number;
  /** Labels and the remove button are left off blocks narrower than this suggests. */
  compact?: boolean;
  /**
   * Every change, with `done` false while a drag is still going and true
   * once it ends (and for clicks and keys, which finish at once).
   */
  onChange: (length: PatternLength, done: boolean) => void;
  className?: string;
}

/** Below this many pixels a press on a block is a click, not a drag. */
const DRAG_THRESHOLD = 4;

/** What a press is dragging: a block's start, its end, or the whole block. */
type Grab = "start" | "end" | "body";

interface Drag {
  grab: Grab;
  /** The block's place in `before`. */
  from: number;
  /** Its place as the drag has left things, for drawing it as the one moving. */
  index: number;
  startX: number;
  scale: number;
  /** Whether the pointer has gone far enough to count as a drag. */
  moved: boolean;
  before: PatternSection[];
}

/**
 * A pattern's stretches as blocks along a line of bars: solid ones play from
 * the top of the pattern, hatched ones are gaps of silence. Drag a playing
 * block to place it in time (the gaps around it make room), drag either edge
 * of a block to resize it from that side. The small buttons on a block switch
 * it between playing and a gap, or remove it. Esc during a drag puts things
 * back. Nothing changes on a plain click.
 */
export function SectionBlocks({ sections, scale: wantedScale, left = 0, maxBars, compact, onChange, className }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  // The blocks as a drag leaves them, untidied, so indices hold until it ends.
  const [working, setWorking] = useState<PatternSection[] | null>(null);
  const drag = useRef<Drag | null>(null);

  const list = working ?? sections;
  const starts = sectionStarts(list);
  // The list as the last change left it, for pointer events that arrive before a re-render.
  const live = useRef(list);
  live.current = list;
  const scale = drag.current?.moved ? drag.current.scale : wantedScale;

  const commit = (next: PatternSection[], done: boolean) => {
    const length = lengthOf(next, maxBars);
    if (!length) return;
    live.current = next;
    setWorking(done ? null : next);
    onChange(length, done);
  };

  /** Commits a finished change, unless it changes nothing. */
  const finish = (next: PatternSection[], from: PatternSection[]) => {
    if (sameSections(next, from)) {
      setWorking(null);
      return;
    }
    commit(next, true);
  };

  const cancelDrag = () => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    // Undo what the drag showed along the way, if anything.
    if (sameSections(live.current, current.before)) setWorking(null);
    else commit(current.before, true);
  };

  // Esc puts a dragged block back where it was.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && drag.current?.moved) {
        event.stopPropagation();
        event.preventDefault();
        cancelDrag();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const startDrag = (event: ReactPointerEvent<HTMLElement>, index: number, grab: Grab) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { grab, from: index, index, startX: event.clientX, scale, moved: false, before: list };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (!current) return;
    event.stopPropagation();
    const dx = event.clientX - current.startX;
    if (!current.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      current.moved = true;
      setWorking(current.before);
    }
    const by = Math.round(dx / current.scale);
    const { before, from } = current;
    const result =
      current.grab === "end"
        ? { list: resizeSection(before, from, before[from].bars + by, maxBars), index: from }
        : current.grab === "start"
          ? resizeSectionStart(before, from, by)
          : shiftSection(before, from, by, maxBars);
    if (sameSections(result.list, live.current)) return;
    current.index = result.index;
    playSnapTick("grid");
    commit(result.list, false);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    drag.current = null;
    if (!current) return;
    event.stopPropagation();
    if (current.moved) finish(live.current, current.before);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step || ["Enter", " ", "Delete", "Backspace"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (step && event.altKey) {
      finish(shiftSection(list, index, step, maxBars).list, list);
    } else if (step) {
      finish(resizeSection(list, index, list[index].bars + step * (event.shiftKey ? 4 : 1), maxBars), list);
    } else if (event.key === "Enter" || event.key === " ") {
      finish(toggleSection(list, index), list);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      finish(removeSection(list, index), list);
    }
  };

  const labelAt = compact ? 40 : 52;
  return (
    <div
      ref={boxRef}
      className={`section-blocks${compact ? " section-blocks--compact" : ""}${className ? ` ${className}` : ""}`}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelDrag}
    >
      {list.map((section, index) => {
        const px = section.bars * scale;
        const moving = drag.current?.moved === true && drag.current.index === index;
        const canSwitch = !sameSections(toggleSection(list, index), list);
        const name = section.rest ? `Gap of ${section.bars} bars` : `Plays ${section.bars} bars from the top`;
        return (
          <div
            key={index}
            role="button"
            tabIndex={0}
            className={`section-blocks__block${section.rest ? " section-blocks__block--gap" : ""}${
              moving ? " section-blocks__block--moving" : ""
            }`}
            style={{ left: left + starts[index] * scale, width: px }}
            onPointerDown={(event) => startDrag(event, index, section.rest ? "end" : "body")}
            onKeyDown={(event) => onKeyDown(event, index)}
            title={`${name}. ${
              section.rest ? "Drag it, or either edge, to resize it." : "Drag it to move it in time; drag either edge to resize it."
            } Keys: ←/→ resize, Alt+←/→ move, Enter switches play/gap, Delete removes.`}
            aria-label={name}
          >
            {px >= 22 && (
              <span className="section-blocks__label">
                {px >= labelAt ? (section.rest ? `gap ${section.bars}` : `▶ ${section.bars}`) : section.bars}
              </span>
            )}
            {px >= 56 && (canSwitch || canRemoveSection(list, index)) && (
              <span className="section-blocks__tools" onPointerDown={(event) => event.stopPropagation()}>
                {canSwitch && (
                  <button
                    type="button"
                    onClick={() => finish(toggleSection(list, index), list)}
                    title={section.rest ? "Make this gap play" : "Make this a gap of silence"}
                    aria-label={section.rest ? `Make it play: ${name}` : `Make it a gap: ${name}`}
                    tabIndex={-1}
                  >
                    ⇄
                  </button>
                )}
                {canRemoveSection(list, index) && (
                  <button
                    type="button"
                    onClick={() => finish(removeSection(list, index), list)}
                    title="Remove this block"
                    aria-label={`Remove: ${name}`}
                    tabIndex={-1}
                  >
                    ×
                  </button>
                )}
              </span>
            )}
            <span
              className="section-blocks__edge section-blocks__edge--start"
              onPointerDown={(event) => startDrag(event, index, "start")}
              aria-hidden="true"
            />
            <span
              className="section-blocks__edge section-blocks__edge--end"
              onPointerDown={(event) => startDrag(event, index, "end")}
              aria-hidden="true"
            />
          </div>
        );
      })}
    </div>
  );
}
