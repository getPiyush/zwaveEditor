import { useLayoutEffect, useRef, useState } from "react";

import { appendSection, lengthOf, sectionsOf } from "../lib/sections";
import type { Pattern } from "../types";
import { type PatternLength, SectionBlocks } from "./SectionBlocks";

interface Props {
  pattern: Pick<Pattern, "bars" | "sections">;
  maxBars: number;
  /** How long a newly added playing stretch is: enough to hear every row once. */
  playBars: number;
  onChange: (length: PatternLength) => void;
}

const MIN_BAR_PX = 6;
const MAX_BAR_PX = 40;
/** Room left after the last bar, so there is space to drag it longer. */
const HEADROOM_BARS = 4;
export const NEW_GAP_BARS = 4;
/** Ruler numbers are kept at least this far apart. */
const LABEL_SPACING_PX = 30;

/**
 * The pattern dialog's length, drawn as blocks along a bar ruler, with
 * buttons to add a playing stretch or a gap at the end.
 */
export function LengthStrip({ pattern, maxBars, playBars, onChange }: Props) {
  const stripRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  // While a drag is under way the scale stays put, so the ruler and blocks don't rescale under the pointer.
  const [heldScale, setHeldScale] = useState<number | null>(null);

  const list = sectionsOf(pattern);
  const total = pattern.bars;

  useLayoutEffect(() => {
    const element = stripRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fitScale = Math.min(MAX_BAR_PX, Math.max(MIN_BAR_PX, width / Math.max(8, total + HEADROOM_BARS)));
  const scale = heldScale ?? fitScale;
  const labelEvery = [1, 2, 4, 8, 16, 32].find((n) => n * scale >= LABEL_SPACING_PX) ?? 64;
  const rulerBars = Math.max(total + HEADROOM_BARS, Math.ceil(width / scale));

  const append = (rest: boolean, bars: number) => {
    const length = lengthOf(appendSection(list, rest, bars, maxBars), maxBars);
    if (length) onChange(length);
  };

  return (
    <div className="length-strip">
      <div className="length-strip__scroll" ref={stripRef}>
        <div className="length-strip__inner" style={{ width: rulerBars * scale }}>
          <div className="length-strip__ruler" aria-hidden="true">
            {Array.from({ length: Math.ceil(rulerBars / labelEvery) }, (_, i) => i * labelEvery).map((bar) => (
              <span key={bar} className="length-strip__tick" style={{ left: bar * scale }}>
                {bar + 1}
              </span>
            ))}
          </div>
          <SectionBlocks
            className="length-strip__blocks"
            sections={list}
            scale={scale}
            maxBars={maxBars}
            onChange={(length, done) => {
              setHeldScale(done ? null : scale);
              onChange(length);
            }}
          />
        </div>
      </div>
      <div className="length-strip__add">
        <button
          type="button"
          className="btn btn--small"
          onClick={() => append(false, playBars)}
          disabled={total >= maxBars}
          title={`Add ${playBars} bars that play the pattern from the top`}
        >
          + Play
        </button>
        <button
          type="button"
          className="btn btn--small"
          onClick={() => append(true, NEW_GAP_BARS)}
          disabled={total >= maxBars}
          title={`Add ${NEW_GAP_BARS} bars of silence`}
        >
          + Gap
        </button>
      </div>
    </div>
  );
}
