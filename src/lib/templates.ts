/**
 * Genre templates: a whole song's starting point in one click. Each sets the
 * tempo and lays out the song's sections, and makes one pattern per part
 * (drums, bass, chords, lead…) as long as the song, silent outside the
 * sections it plays in, so each part is a single track.
 */
import type { TransitionKind } from "../bindings/TransitionKind";
import type { Pattern, PatternRow, PatternSection, SynthPatch, SynthVoice, TrackFx } from "../types";
import { barSeconds, beatSeconds, newRowId, STEPS_PER_BAR, synthRow } from "./beat";
import { buildRows, nearestNote, parseProgression, type ChordSpec, type Key } from "./chords";
import { DEFAULT_FX } from "./fx";
import { slideChanges } from "./slides";
import { synthPreset } from "./synthPatch";
import { accentBeats } from "./velocity";

export type SectionName = "Intro" | "Build" | "Drop" | "Breakdown" | "Outro";

export interface TemplateSection {
  name: SectionName;
  bars: number;
}

/** What a part sounds like and where it plays, before it is laid out over the song. */
interface PartSpec {
  name: string;
  rows: PatternRow[];
  in: SectionName[];
  swing?: number;
  fx?: Partial<TrackFx>;
}

export interface Genre {
  id: string;
  label: string;
  blurb: string;
  bpm: number;
  key: Key;
  progression: string;
  sections: TemplateSection[];
  parts: (ctx: Ctx) => PartSpec[];
}

/** What a genre's parts are written from. */
interface Ctx {
  chords: ChordSpec[];
  bpm: number;
}

/** A template ready to render: patterns for its parts, its markers and risers, in bars from its start. */
export interface TemplatePlan {
  bpm: number;
  bars: number;
  markers: { name: string; bar: number }[];
  parts: { name: string; pattern: Pattern; fx?: TrackFx; plays: SectionName[] }[];
  transitions: { kind: TransitionKind; bars: number; bar: number; label: string }[];
}

// ---------- Rows ----------

/** A one-bar drum row, its offbeats softer if `accent`. */
function drum(voice: SynthVoice, hits: number[], opts: { gain?: number; accent?: boolean } = {}): PatternRow {
  const row = synthRow(voice, hits);
  if (opts.gain !== undefined) row.gain = opts.gain;
  return opts.accent ? { ...row, ...accentBeats(row) } : row;
}

const every = (from: number, step: number) =>
  Array.from({ length: Math.ceil((STEPS_PER_BAR - from) / step) }, (_, i) => from + i * step);

/**
 * An eight-bar snare roll for a build: quarters, then eighths, then
 * sixteenths, getting louder all the way to the drop.
 */
function snareRoll(voice: SynthVoice = "snare"): PatternRow {
  const bars = 8;
  const length = bars * STEPS_PER_BAR;
  const steps = Array.from({ length }, (_, i) => {
    const bar = Math.floor(i / STEPS_PER_BAR);
    const rate = bar < 4 ? 4 : bar < 6 ? 2 : 1;
    return i % rate === 0;
  });
  const velocities = steps.map((on, i) => (on ? Math.round((0.25 + 0.75 * (i / length)) * 20) / 20 : null));
  return { ...synthRow(voice), steps, velocities: velocities.map((v) => (v !== null && v >= 1 ? null : v)), gain: 0.7 };
}

/** A synth row from a preset, with a note (or rest) per step. */
function synthLine(
  presetId: string,
  notes: (number | null)[],
  opts: { patch?: Partial<SynthPatch>; gain?: number; slide?: boolean; accent?: boolean } = {},
): PatternRow {
  const preset = synthPreset(presetId)!;
  let row: PatternRow = {
    id: newRowId(),
    sound: { kind: "analog", patch: { ...preset.patch, ...opts.patch } },
    steps: notes.map((n) => n !== null),
    stepNotes: notes,
    gain: opts.gain ?? preset.gain,
    note: notes.find((n) => n !== null) ?? preset.note,
    choke: preset.choke,
    muted: false,
  };
  if (opts.slide) row = { ...row, ...slideChanges(row) };
  if (opts.accent) row = { ...row, ...accentBeats(row) };
  return row;
}

/**
 * A bass line over the progression, one chord a bar: `hits` gives each bar's
 * steps and how far above the chord's root each plays.
 */
function bassLine(ctx: Ctx, near: number, hits: [step: number, interval: number][]): (number | null)[] {
  const notes: (number | null)[] = Array(ctx.chords.length * STEPS_PER_BAR).fill(null);
  ctx.chords.forEach((chord, bar) => {
    const root = nearestNote(chord.root, near);
    for (const [step, interval] of hits) notes[bar * STEPS_PER_BAR + step] = root + interval;
  });
  return notes;
}

const chordRows = (ctx: Ctx, sound: string, rhythm: "hold" | "offbeat" | "pump") =>
  buildRows({ chords: ctx.chords, stepsPerChord: 16, sound, mode: "chords", rhythm, arpPattern: "up", arpRate: 1, arpOctaves: 1, bass: null })
    .rows;

const arpRow = (ctx: Ctx, rate: number, pattern: "up" | "upDown") =>
  buildRows({ chords: ctx.chords, stepsPerChord: 16, sound: "analog:pluck", mode: "arp", rhythm: "hold", arpPattern: pattern, arpRate: rate, arpOctaves: 2, bass: null })
    .rows;

// ---------- Effects ----------

const pump = (depth = 0.7): Partial<TrackFx> => ({ duck: depth, duckRelease: 0.6 });
const space = (reverb = 0.55, wet = 0.3): Partial<TrackFx> => ({ reverb, wet });
/** A dotted-eighth echo, the classic trance and house delay. */
const echo = (bpm: number): Partial<TrackFx> => ({ delay: Number((beatSeconds(bpm) * 0.75).toFixed(4)), feedback: 0.35, wet: 0.25 });
const makeRoom: Partial<TrackFx> = { eq: { low: -10, mid: 0, midHz: 1000, high: 2 } };

// ---------- Genres ----------

const FOUR_ON_THE_FLOOR = [0, 4, 8, 12];
const OFFBEATS = [2, 6, 10, 14];

export const GENRES: Genre[] = [
  {
    id: "house",
    label: "House",
    blurb: "124 BPM four-on-the-floor, off-beat bass and chord stabs, a pad breakdown.",
    bpm: 124,
    key: { root: 9, minor: true },
    progression: "i VI III VII",
    sections: [
      { name: "Intro", bars: 8 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Breakdown", bars: 8 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Outro", bars: 8 },
    ],
    parts: (ctx) => [
      {
        name: "Groove",
        rows: [drum("kick", FOUR_ON_THE_FLOOR), drum("closedHat", every(0, 2), { accent: true, gain: 0.45 })],
        in: ["Intro", "Build", "Drop", "Outro"],
        swing: 0.15,
      },
      {
        name: "Top drums",
        rows: [drum("clap", [4, 12]), drum("openHat", OFFBEATS, { gain: 0.4 }), drum("shaker", every(0, 1), { accent: true, gain: 0.3 })],
        in: ["Drop"],
        swing: 0.15,
      },
      { name: "Roll", rows: [snareRoll("clap")], in: ["Build"] },
      {
        name: "Bass",
        rows: [synthLine("sub", bassLine(ctx, 38, OFFBEATS.map((s) => [s, 0])), { patch: { length: 1.5 } })],
        in: ["Drop"],
        fx: pump(),
        swing: 0.15,
      },
      { name: "Stabs", rows: chordRows(ctx, "analog:stab", "offbeat"), in: ["Drop"], fx: { ...pump(0.4), ...space(0.35, 0.2), ...makeRoom }, swing: 0.15 },
      { name: "Pad", rows: chordRows(ctx, "analog:pad", "hold"), in: ["Breakdown", "Build"], fx: { ...space(), ...makeRoom } },
    ],
  },
  {
    id: "techno",
    label: "Techno",
    blurb: "130 BPM driving kick, rolling hats, a squelchy acid line with slides, a dark pad.",
    bpm: 130,
    key: { root: 5, minor: true },
    progression: "i i VI VII",
    sections: [
      { name: "Intro", bars: 16 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Breakdown", bars: 8 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Outro", bars: 8 },
    ],
    parts: (ctx) => [
      {
        name: "Groove",
        rows: [drum("kick", FOUR_ON_THE_FLOOR), drum("closedHat", every(0, 1), { accent: true, gain: 0.35 }), drum("rim", [3, 11], { gain: 0.4 })],
        in: ["Intro", "Build", "Drop", "Outro"],
      },
      { name: "Top drums", rows: [drum("clap", [4, 12], { gain: 0.7 }), drum("openHat", OFFBEATS, { gain: 0.45 })], in: ["Drop"] },
      { name: "Roll", rows: [snareRoll()], in: ["Build"] },
      {
        name: "Acid",
        rows: [
          synthLine(
            "acid",
            bassLine(ctx, 45, [[0, 0], [2, 12], [3, 0], [6, 3], [7, 0], [8, 10], [10, 0], [11, 12], [13, 7], [14, 0]]),
            { slide: true, accent: true, gain: 0.85, patch: { sustain: 0.45, decay: 0.25 } },
          ),
        ],
        in: ["Build", "Drop"],
        fx: { ...pump(0.5), drive: { amount: 0.25, mode: "soft", mix: 1 } },
      },
      { name: "Pad", rows: chordRows(ctx, "analog:pad", "hold"), in: ["Intro", "Breakdown"], fx: { ...space(0.7, 0.35), ...makeRoom } },
    ],
  },
  {
    id: "trance",
    label: "Trance",
    blurb: "138 BPM rolling bass, pumping supersaw chords, a plucked arpeggio and a long breakdown.",
    bpm: 138,
    key: { root: 9, minor: true },
    progression: "i VI III VII",
    sections: [
      { name: "Intro", bars: 16 },
      { name: "Breakdown", bars: 16 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Outro", bars: 8 },
    ],
    parts: (ctx) => [
      {
        name: "Groove",
        rows: [drum("kick", FOUR_ON_THE_FLOOR), drum("closedHat", every(0, 1), { accent: true, gain: 0.3 })],
        in: ["Intro", "Build", "Drop", "Outro"],
      },
      { name: "Top drums", rows: [drum("clap", [4, 12], { gain: 0.7 }), drum("openHat", OFFBEATS, { gain: 0.45 })], in: ["Drop"] },
      { name: "Roll", rows: [snareRoll()], in: ["Build"] },
      {
        name: "Rolling bass",
        rows: [
          synthLine(
            "acid",
            bassLine(ctx, 40, [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15].map((s) => [s, 0])),
            { patch: { resonance: 0.2, cutoff: 500, envAmount: 0.45, decay: 0.12 }, gain: 0.5 },
          ),
        ],
        in: ["Intro", "Drop"],
        fx: pump(0.5),
      },
      { name: "Supersaws", rows: chordRows(ctx, "analog:supersaw", "pump"), in: ["Drop"], fx: { ...pump(), ...space(0.45, 0.25), ...makeRoom } },
      { name: "Pad", rows: chordRows(ctx, "analog:pad", "hold"), in: ["Breakdown", "Build"], fx: { ...space(0.7, 0.35), ...makeRoom } },
      { name: "Arp", rows: arpRow(ctx, 1, "upDown"), in: ["Breakdown", "Build", "Drop"], fx: { ...echo(ctx.bpm), ...pump(0.35) } },
    ],
  },
  {
    id: "dubstep",
    label: "Dubstep",
    blurb: "140 BPM half-time drums, a growling Reese with slides over a sub, a pad intro.",
    bpm: 140,
    key: { root: 5, minor: true },
    progression: "i VI iv v",
    sections: [
      { name: "Intro", bars: 16 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Breakdown", bars: 8 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Outro", bars: 8 },
    ],
    parts: (ctx) => [
      { name: "Hats", rows: [drum("closedHat", every(0, 2), { accent: true, gain: 0.45 })], in: ["Intro", "Build", "Drop", "Outro"] },
      { name: "Drums", rows: [drum("kick", [0, 10]), drum("snare", [8]), drum("clap", [8], { gain: 0.5 })], in: ["Drop"] },
      { name: "Roll", rows: [snareRoll()], in: ["Build"] },
      {
        name: "Growl",
        rows: [
          synthLine("reese", bassLine(ctx, 38, [[0, 0], [3, 12], [6, 0], [11, 7], [12, 12], [14, 0]]), {
            slide: true,
            patch: { length: 2, glide: 0.06 },
          }),
        ],
        in: ["Drop"],
        fx: { drive: { amount: 0.6, mode: "fold", mix: 1 }, comp: { threshold: -20, ratio: 4, attack: 15, release: 100, makeup: 5 } },
      },
      { name: "Sub", rows: [synthLine("sub", bassLine(ctx, 31, [[0, 0]]), { patch: { length: 16 } })], in: ["Drop"] },
      { name: "Pad", rows: chordRows(ctx, "analog:pad", "hold"), in: ["Intro", "Breakdown", "Build"], fx: { ...space(0.7, 0.35), ...makeRoom } },
    ],
  },
  {
    id: "dnb",
    label: "Drum & Bass",
    blurb: "174 BPM two-step breaks with ghost snares, a sliding Reese, a pad and an echoing arpeggio.",
    bpm: 174,
    key: { root: 2, minor: true },
    progression: "i VI III VII",
    sections: [
      { name: "Intro", bars: 16 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Breakdown", bars: 16 },
      { name: "Build", bars: 8 },
      { name: "Drop", bars: 16 },
      { name: "Outro", bars: 8 },
    ],
    parts: (ctx) => [
      { name: "Hats", rows: [drum("closedHat", every(0, 2), { gain: 0.45 }), drum("shaker", every(0, 1), { accent: true, gain: 0.3 })], in: ["Intro", "Build", "Drop", "Outro"] },
      {
        name: "Breaks",
        rows: [
          drum("kick", [0, 10]),
          drum("snare", [4, 12]),
          { ...drum("snare", [7, 15], { gain: 0.9 }), velocities: Array.from({ length: 16 }, (_, i) => (i === 7 || i === 15 ? 0.25 : null)) },
        ],
        in: ["Drop", "Outro"],
      },
      { name: "Roll", rows: [snareRoll()], in: ["Build"] },
      {
        name: "Reese",
        rows: [synthLine("reese", bassLine(ctx, 38, [[0, 0], [10, 0], [12, 7]]), { slide: true, patch: { length: 4, glide: 0.12 } })],
        in: ["Drop"],
        fx: { drive: { amount: 0.2, mode: "soft", mix: 1 } },
      },
      { name: "Pad", rows: chordRows(ctx, "analog:pad", "hold"), in: ["Intro", "Breakdown", "Build"], fx: { ...space(0.7, 0.35), ...makeRoom } },
      { name: "Arp", rows: arpRow(ctx, 2, "up"), in: ["Breakdown", "Drop"], fx: echo(ctx.bpm) },
    ],
  },
];

export function genre(id: string): Genre | undefined {
  return GENRES.find((g) => g.id === id);
}

/** Play and rest stretches for a part, merging neighbours; none if it plays throughout. */
export function partSections(sections: TemplateSection[], plays: SectionName[]): PatternSection[] | undefined {
  const merged: PatternSection[] = [];
  for (const section of sections) {
    const rest = !plays.includes(section.name);
    const last = merged[merged.length - 1];
    if (last && !!last.rest === rest) last.bars += section.bars;
    else merged.push(rest ? { bars: section.bars, rest: true } : { bars: section.bars });
  }
  return merged.some((s) => s.rest) ? merged : undefined;
}

/** Lays a genre out as a song in `key`: its patterns, markers and risers. */
export function planTemplate(g: Genre, key: Key): TemplatePlan {
  const chords = parseProgression(g.progression, key) ?? [];
  const ctx: Ctx = { chords, bpm: g.bpm };
  const bars = g.sections.reduce((sum, s) => sum + s.bars, 0);

  const markers: TemplatePlan["markers"] = [];
  const transitions: TemplatePlan["transitions"] = [];
  let bar = 0;
  for (const section of g.sections) {
    markers.push({ name: section.name, bar });
    // A riser fills each build, ending on the next section's downbeat.
    if (section.name === "Build") transitions.push({ kind: "riser", bars: section.bars, bar, label: `Riser · ${section.bars} bars` });
    bar += section.bars;
  }

  const parts = g.parts(ctx).flatMap((part) => {
    if (!g.sections.some((s) => part.in.includes(s.name))) return [];
    const pattern: Pattern = {
      bpm: g.bpm,
      bars,
      swing: part.swing ?? 0,
      rows: part.rows,
      sections: partSections(g.sections, part.in),
    };
    const plays = [...new Set(g.sections.map((s) => s.name).filter((name) => part.in.includes(name)))];
    return [{ name: part.name, pattern, fx: part.fx ? { ...DEFAULT_FX, ...part.fx } : undefined, plays }];
  });

  return { bpm: g.bpm, bars, markers, parts, transitions };
}

/** How long a template's song runs, as "2:19". */
export function templateLength(g: Genre): string {
  const seconds = Math.round(g.sections.reduce((sum, s) => sum + s.bars, 0) * barSeconds(g.bpm));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
