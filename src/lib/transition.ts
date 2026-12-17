import type { TransitionKind } from "../bindings/TransitionKind";
import { barSeconds } from "./beat";

/** A transition the toolbar offers: a kind and a length in bars. */
export interface TransitionChoice {
  id: string;
  kind: TransitionKind;
  bars: number;
  label: string;
  /** Builds lead into the playhead's bar line; landings start on it. */
  leadsIn: boolean;
}

const choice = (kind: TransitionKind, name: string, bars: number, leadsIn: boolean): TransitionChoice => ({
  id: `${kind}:${bars}`,
  kind,
  bars,
  label: kind === "impact" ? name : `${name} · ${bars} bar${bars === 1 ? "" : "s"}`,
  leadsIn,
});

export const TRANSITIONS: { group: string; choices: TransitionChoice[] }[] = [
  {
    group: "Build into the playhead",
    choices: [
      choice("snareRoll", "Snare roll", 1, true),
      choice("snareRoll", "Snare roll", 2, true),
      choice("snareRoll", "Snare roll", 4, true),
      choice("riser", "Riser", 2, true),
      choice("riser", "Riser", 4, true),
      choice("riser", "Riser", 8, true),
    ],
  },
  {
    group: "Land on the playhead",
    choices: [choice("impact", "Impact", 1, false), choice("downlifter", "Downlifter", 2, false), choice("downlifter", "Downlifter", 4, false)],
  },
];

export function transitionChoice(id: string): TransitionChoice | undefined {
  return TRANSITIONS.flatMap((g) => g.choices).find((c) => c.id === id);
}

/**
 * Where a transition starts on the timeline. A build ends on the bar line at
 * or after the playhead, so it leads straight into it; it is pushed later if
 * that would start it before the session does. A landing starts on the bar
 * line at or before the playhead.
 */
export function transitionStart(choice: TransitionChoice, playhead: number, bpm: number): number {
  const bar = barSeconds(bpm);
  if (!choice.leadsIn) return Math.max(0, Math.floor(playhead / bar + 1e-6) * bar);
  const length = choice.bars * bar;
  const end = Math.max(Math.ceil(playhead / bar - 1e-6) * bar, length);
  return end - length;
}
