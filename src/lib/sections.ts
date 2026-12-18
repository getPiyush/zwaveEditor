import type { Pattern, PatternSection } from "../types";

/** The longest a pattern can be, as the renderer allows. */
export const MAX_PATTERN_BARS = 200;

/**
 * Editing a pattern's length as a list of stretches that play or rest, the
 * way the length strip shows it. Every playing stretch starts from the top
 * of the pattern, so two playing stretches side by side are not the same as
 * one long one; two gaps side by side are, and are merged.
 */

/** The pattern's stretches; a plain length is one playing stretch. */
export function sectionsOf(pattern: Pick<Pattern, "bars" | "sections">): PatternSection[] {
  return pattern.sections?.length ? pattern.sections.map((s) => ({ ...s })) : [{ bars: pattern.bars }];
}

/**
 * The length as a pattern stores it, after tidying: whole bars of at least
 * one, neighbouring gaps merged. Returns null when nothing would play or the
 * total runs past `maxBars`.
 */
export function lengthOf(
  list: PatternSection[],
  maxBars: number,
): { bars: number; sections?: PatternSection[] } | null {
  const tidy: PatternSection[] = [];
  for (const section of list) {
    const bars = Math.max(1, Math.round(section.bars));
    const last = tidy[tidy.length - 1];
    if (section.rest && last?.rest) last.bars += bars;
    else tidy.push(section.rest ? { bars, rest: true } : { bars });
  }
  if (!tidy.some((s) => !s.rest)) return null;
  const bars = tidy.reduce((sum, s) => sum + s.bars, 0);
  if (bars > maxBars) return null;
  return tidy.length === 1 ? { bars } : { bars, sections: tidy };
}

/** Bar on which each stretch starts, counted from 0. */
export function sectionStarts(list: PatternSection[]): number[] {
  let at = 0;
  return list.map((s) => {
    const start = at;
    at += s.bars;
    return start;
  });
}

/** Sets one stretch's length, keeping the total within `maxBars`. */
export function resizeSection(list: PatternSection[], index: number, bars: number, maxBars: number): PatternSection[] {
  const others = list.reduce((sum, s, i) => (i === index ? sum : sum + s.bars), 0);
  const fitted = Math.max(1, Math.min(Math.round(bars), maxBars - others));
  return list.map((s, i) => (i === index ? { ...s, bars: fitted } : s));
}

/** Turns a playing stretch into a gap or back, unless that would leave nothing playing. */
export function toggleSection(list: PatternSection[], index: number): PatternSection[] {
  const next = list.map((s, i) => (i === index ? (s.rest ? { bars: s.bars } : { bars: s.bars, rest: true }) : s));
  return next.some((s) => !s.rest) ? next : list;
}

/** Whether a stretch can go: not if it is the only one that plays. */
export function canRemoveSection(list: PatternSection[], index: number): boolean {
  return list.length > 1 && list.some((s, i) => i !== index && !s.rest);
}

export function removeSection(list: PatternSection[], index: number): PatternSection[] {
  return canRemoveSection(list, index) ? list.filter((_, i) => i !== index) : list;
}

/** Cuts a stretch in two, `atBar` bars into it. */
export function splitSection(list: PatternSection[], index: number, atBar: number): PatternSection[] {
  const section = list[index];
  if (!section || atBar < 1 || atBar >= section.bars) return list;
  const head = { ...section, bars: atBar };
  const tail = { ...section, bars: section.bars - atBar };
  return [...list.slice(0, index), head, tail, ...list.slice(index + 1)];
}

/** Adds a stretch at the end, shortened to fit within `maxBars`; unchanged if there is no room. */
export function appendSection(list: PatternSection[], rest: boolean, bars: number, maxBars: number): PatternSection[] {
  const used = list.reduce((sum, s) => sum + s.bars, 0);
  const fitted = Math.min(Math.max(1, Math.round(bars)), maxBars - used);
  if (fitted < 1) return list;
  return [...list, rest ? { bars: fitted, rest: true } : { bars: fitted }];
}

/** Whether two lists of stretches are the same, bar for bar. */
export function sameSections(a: PatternSection[], b: PatternSection[]): boolean {
  return a.length === b.length && a.every((s, i) => s.bars === b[i].bars && !s.rest === !b[i].rest);
}

/**
 * Moves a playing stretch `by` bars later (earlier when negative) inside the
 * pattern: the gap before it grows as the gap after it shrinks, so the
 * stretches around it stay where they are. It can't move earlier than the
 * gap before it allows; moving later than the gap after it allows pushes
 * what follows along. Returns the new list and where the stretch is in it.
 */
export function shiftSection(
  list: PatternSection[],
  index: number,
  by: number,
  maxBars: number,
): { list: PatternSection[]; index: number } {
  const section = list[index];
  if (!section || section.rest) return { list, index };
  const prev = list[index - 1];
  const next = list[index + 1];
  const gapBefore = prev?.rest ? prev.bars : 0;
  const gapAfter = next?.rest ? next.bars : 0;
  const total = list.reduce((sum, s) => sum + s.bars, 0);
  const shift = Math.max(-gapBefore, Math.min(Math.round(by), gapAfter + maxBars - total));
  if (shift === 0) return { list, index };
  const head = list.slice(0, prev?.rest ? index - 1 : index);
  const tail = list.slice(next?.rest ? index + 2 : index + 1);
  const newBefore = gapBefore + shift;
  const newAfter = Math.max(0, gapAfter - shift);
  const out = [
    ...head,
    ...(newBefore > 0 ? [{ bars: newBefore, rest: true }] : []),
    section,
    ...(newAfter > 0 ? [{ bars: newAfter, rest: true }] : []),
    ...tail,
  ];
  return { list: out, index: head.length + (newBefore > 0 ? 1 : 0) };
}

/**
 * Moves the boundary between a stretch and the one before it `by` bars,
 * keeping the stretch's end where it is. Each keeps at least a bar, except a
 * gap before it, which closes up when it reaches none. At the very start, a
 * playing stretch moved later opens a gap ahead of it.
 */
export function resizeSectionStart(
  list: PatternSection[],
  index: number,
  by: number,
): { list: PatternSection[]; index: number } {
  const section = list[index];
  if (!section) return { list, index };
  const prev = list[index - 1];
  const least = prev ? (prev.rest ? -prev.bars : -(prev.bars - 1)) : 0;
  const shift = Math.max(least, Math.min(Math.round(by), section.bars - 1));
  if (shift === 0 || (!prev && section.rest)) return { list, index };
  const head = list.slice(0, prev ? index - 1 : index);
  const tail = list.slice(index + 1);
  const before = prev ? prev.bars + shift : shift;
  const out = [
    ...head,
    ...(before > 0 ? [prev ? { ...prev, bars: before } : { bars: before, rest: true }] : []),
    { ...section, bars: section.bars - shift },
    ...tail,
  ];
  return { list: out, index: head.length + (before > 0 ? 1 : 0) };
}
