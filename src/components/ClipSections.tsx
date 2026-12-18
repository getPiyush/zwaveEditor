import { useState } from "react";

import { longestRowBars } from "../lib/beat";
import { timeToX } from "../lib/waveform";
import { appendSection, lengthOf, MAX_PATTERN_BARS, sameSections, sectionsOf } from "../lib/sections";
import type { Pattern, PatternSection, Track, ViewRange } from "../types";
import { NEW_GAP_BARS } from "./LengthStrip";
import { type PatternLength, SectionBlocks } from "./SectionBlocks";

interface Props {
  track: Track;
  pattern: Pattern;
  view: ViewRange;
  laneWidth: number;
  /** Saves the new length and re-renders every copy of the beat. */
  onChange: (length: PatternLength) => Promise<void>;
}

/**
 * Beat mode: along the bottom of a beat's clip on its timeline row, the
 * stretches it plays and the gaps it rests, to drag, click and resize right
 * there. The beat re-renders once a change is let go.
 */
export function ClipSections({ track, pattern, view, laneWidth, onChange }: Props) {
  // A change being rendered: shown in place of the pattern until the new clip arrives.
  const [pending, setPending] = useState<PatternSection[] | null>(null);

  const list = pending ?? sectionsOf(pattern);
  // Bars as the clip is drawn, so blocks line up even if the clip was stretched.
  const barSecs = track.clip.durationSecs / pattern.bars;
  const left = timeToX(track.offset, view, laneWidth);
  const scale = timeToX(track.offset + barSecs, view, laneWidth) - left;
  const total = list.reduce((sum, s) => sum + s.bars, 0);
  const end = left + total * scale;
  if (scale <= 0 || end < 0 || left > laneWidth) return null;

  const save = async (length: PatternLength) => {
    // A drag that ends where it began changes nothing, so nothing re-renders.
    if (sameSections(sectionsOf(length), sectionsOf(pattern))) return;
    setPending(sectionsOf(length));
    try {
      await onChange(length);
    } finally {
      setPending(null);
    }
  };

  const append = (rest: boolean, bars: number) => {
    const length = lengthOf(appendSection(list, rest, bars, MAX_PATTERN_BARS), MAX_PATTERN_BARS);
    if (length) void save(length);
  };

  return (
    <div className={`clip-sections${pending ? " clip-sections--rendering" : ""}`}>
      <SectionBlocks
        sections={list}
        scale={scale}
        left={left}
        maxBars={MAX_PATTERN_BARS}
        compact
        onChange={(length, done) => {
          if (done) void save(length);
        }}
      />
      {end + 60 < laneWidth && (
        <div className="clip-sections__add" style={{ left: end + 4 }} onPointerDown={(event) => event.stopPropagation()}>
          <button
            type="button"
            onClick={() => append(false, longestRowBars(pattern))}
            disabled={total >= MAX_PATTERN_BARS || pending !== null}
            title="Add bars at the end that play this beat from the top"
          >
            +▶
          </button>
          <button
            type="button"
            onClick={() => append(true, NEW_GAP_BARS)}
            disabled={total >= MAX_PATTERN_BARS || pending !== null}
            title={`Add ${NEW_GAP_BARS} bars of silence at the end`}
          >
            +gap
          </button>
        </div>
      )}
    </div>
  );
}
