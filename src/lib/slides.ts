import type { PatternRow } from "../types";

/** Only the EDM synth slides: its notes can be held and bent into the next. */
export function canSlide(row: PatternRow): boolean {
  return row.sound.kind === "analog";
}

/** Whether a step slides in from the note before it. */
export function slideAt(row: PatternRow, index: number): boolean {
  return row.slides?.[index] ?? false;
}

/** The row's slides with one step's changed; a row with none drops the list. */
export function withSlide(row: PatternRow, index: number, on: boolean): Pick<PatternRow, "slides"> {
  const slides = row.steps.map((_, i) => row.slides?.[i] ?? false);
  slides[index] = on;
  return { slides: slides.some(Boolean) ? slides : undefined };
}

/**
 * Whether a lit step has a note before it to slide from, in the same loop of
 * the row. The first lit step has none, so a slide there just plays.
 */
export function hasNoteBefore(row: PatternRow, index: number): boolean {
  return row.steps.slice(0, index).some(Boolean);
}

/**
 * Slides each step into the next wherever the note changes between
 * neighbouring lit steps: an instant acid or gliding-bass line.
 */
export function slideChanges(row: PatternRow): Pick<PatternRow, "slides"> {
  let previous: number | null = null;
  const slides = row.steps.map((on, i) => {
    if (!on) return false;
    const note = row.stepNotes?.[i] ?? row.note;
    const slide = previous !== null && previous !== note;
    previous = note;
    return slide;
  });
  return { slides: slides.some(Boolean) ? slides : undefined };
}
