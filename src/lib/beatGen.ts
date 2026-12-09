/**
 * The beat generator: turns a vocal's analysis into a handful of beat
 * patterns built from the built-in voices.
 *
 * Each style is a template that bends to the vocal:
 * - the tempo and bar grid come from the vocal, so the beat sits under it;
 * - the kick locks to the syllables the vocal leans on hardest, while hats,
 *   percussion and melody leave room where the voice is busy;
 * - bass and chords follow the four-bar progression fitted to what is sung;
 * - melodies sit away from the vocal's range, so they don't mask it;
 * - a fill marks the end of each line, every `phraseBars` bars;
 * - the swing leans towards the vocal's own.
 *
 * Styles are ranked by how well they suit the take (tempo, flow, sung or
 * rapped, major or minor), and a seed picks instruments and details, so
 * "Regenerate" gives fresh takes on the same analysis.
 */

import { barSeconds, clampBpm, newPatternId, STEPS_PER_BAR, synthRow, voiceInfo } from "./beat";
import type { Chord, Pattern, PatternRow, SynthVoice, VocalAnalysis } from "../types";

/** The most variations offered at once. */
export const MAX_VARIATIONS = 5;

/** How many bars a variation is while it is auditioned. */
export const PREVIEW_PATTERN_BARS = 8;

/** The longest a rendered pattern can be (mirrors `MAX_BARS` in `pattern.rs`). */
const MAX_PATTERN_BARS = 200;

export type BeatStyle = "boomBap" | "trap" | "lofi" | "rnb" | "afro" | "desi" | "cinematic";

export interface BeatVariation {
  id: string;
  style: BeatStyle;
  /** "Boom bap", "Trap", … */
  styleName: string;
  /** One line about what it plays and how it follows the vocal. */
  description: string;
  /** The instruments it uses, by label. */
  instruments: string[];
  /** 0–1: how well the style suits the vocal. */
  fit: number;
  /** PREVIEW_PATTERN_BARS long; `fullLengthPattern` stretches it under the whole vocal. */
  pattern: Pattern;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function keyName(root: number, minor: boolean): string {
  return `${NOTE_NAMES[((root % 12) + 12) % 12]} ${minor ? "minor" : "major"}`;
}

export function chordName(chord: Chord): string {
  return `${NOTE_NAMES[chord.root % 12]}${chord.minor ? "m" : ""}`;
}

/** "Rapped", "Sung", or "Half sung" — from how much of the voice holds a pitch. */
export function deliveryName(a: VocalAnalysis): string {
  if (a.voicedRatio >= 0.6) return "Sung";
  if (a.voicedRatio >= 0.35) return "Half sung";
  return "Rapped / spoken";
}

/** "Dense", "Steady" or "Sparse" — from syllables per beat. */
export function flowName(a: VocalAnalysis): string {
  if (a.onsetsPerBeat >= 2.2) return "Dense";
  if (a.onsetsPerBeat >= 1.1) return "Steady";
  return "Sparse";
}

// ---------- Small deterministic random ----------

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length) % items.length];
}

// ---------- Musical helpers ----------

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];
const MAJOR_PENTA = [0, 2, 4, 7, 9];
const MINOR_PENTA = [0, 3, 5, 7, 10];

/** The note of pitch class `pc` nearest to `near`. */
function nearestNote(pc: number, near: number): number {
  const base = near - (((near - pc) % 12) + 12) % 12;
  return near - base > 6 ? base + 12 : base;
}

/** Moves a note by octaves into the voice's range. */
function inRange(note: number, voice: SynthVoice): number {
  const [low, high] = voiceInfo(voice).range;
  let n = note;
  while (n < low) n += 12;
  while (n > high) n -= 12;
  return n;
}

/** The chord's tones above its root: root, third, fifth (and seventh). */
function chordTones(chord: Chord, seventh = false): number[] {
  const tones = [0, chord.minor ? 3 : 4, 7];
  if (seventh) tones.push(chord.minor ? 10 : 11);
  return tones;
}

// ---------- Rows ----------

interface Ctx {
  a: VocalAnalysis;
  bpm: number;
  chords: Chord[];
  /** Accent per step, 0–1. */
  accents: number[];
  dense: boolean;
  sung: boolean;
  /** Where melodies should sit: well clear of the voice. */
  melodyCentre: number;
  /** Bars between line ends, for fills: 2, 4 or 8. */
  lineBars: number;
  rng: Rng;
}

function stepsOf(length: number, on: Iterable<number>): boolean[] {
  const steps = Array<boolean>(length).fill(false);
  for (const i of on) if (i >= 0 && i < length) steps[i] = true;
  return steps;
}

/** A one-bar drum row. */
function drum(voice: SynthVoice, on: number[], gain?: number, pan = 0): PatternRow {
  const row = synthRow(voice, on);
  return { ...row, gain: gain ?? row.gain, pan: pan || undefined };
}

/**
 * A tuned row across the four-bar progression. `hits(bar)` gives each bar's
 * steps and notes.
 */
function tuned(
  voice: SynthVoice,
  bars: number,
  hits: (bar: number) => { step: number; note: number }[],
  gain?: number,
  pan = 0,
): PatternRow {
  const row = synthRow(voice);
  const length = bars * STEPS_PER_BAR;
  const steps = Array<boolean>(length).fill(false);
  const stepNotes = Array<number | null>(length).fill(null);
  for (let bar = 0; bar < bars; bar++) {
    for (const { step, note } of hits(bar)) {
      const index = bar * STEPS_PER_BAR + step;
      if (step < 0 || step >= STEPS_PER_BAR) continue;
      steps[index] = true;
      stepNotes[index] = inRange(note, voice);
    }
  }
  const first = stepNotes.find((n) => n !== null) ?? row.note;
  return { ...row, steps, stepNotes, note: first, gain: gain ?? row.gain, pan: pan || undefined };
}

/** Three (or four) stacked rows, one per chord tone, on the given steps of each bar. */
function chordRows(
  ctx: Ctx,
  voice: SynthVoice,
  rhythm: (bar: number) => number[],
  centre: number,
  opts: { seventh?: boolean; gain?: number } = {},
): PatternRow[] {
  const count = opts.seventh ? 4 : 3;
  const rows: PatternRow[] = [];
  for (let tone = 0; tone < count; tone++) {
    rows.push(
      tuned(
        voice,
        4,
        (bar) => {
          const chord = ctx.chords[bar % ctx.chords.length];
          const root = inRange(nearestNote(chord.root, centre - 4), voice);
          const note = root + chordTones(chord, opts.seventh)[tone];
          return rhythm(bar).map((step) => ({ step, note }));
        },
        (opts.gain ?? voiceInfo(voice).gain) * (tone === 0 ? 1 : 0.8),
        // Spread the voicing a touch, so the chord is wide but the root centred.
        tone === 0 ? 0 : tone % 2 === 1 ? -0.25 : 0.25,
      ),
    );
  }
  return rows;
}

/** A bass line on chord roots, on `rhythm(bar)` steps, with optional fifths and approach notes. */
function bassRow(
  ctx: Ctx,
  voice: SynthVoice,
  rhythm: (bar: number) => number[],
  centre: number,
  opts: { fifths?: boolean; approach?: boolean } = {},
): PatternRow {
  return tuned(voice, 4, (bar) => {
    const chord = ctx.chords[bar % ctx.chords.length];
    const next = ctx.chords[(bar + 1) % ctx.chords.length];
    const root = nearestNote(chord.root, centre);
    const steps = rhythm(bar);
    return steps.map((step, i) => {
      let note = root;
      if (opts.fifths && i % 2 === 1) note = root + 7;
      // The last hit of the bar leans towards the next chord.
      if (opts.approach && i === steps.length - 1 && steps.length > 1 && step >= 12) {
        const target = nearestNote(next.root, centre);
        note = target + (target > root ? -1 : 1);
      }
      return { step, note };
    });
  });
}

/**
 * A short melodic motif: notes of each bar's chord and the scale, on eighth
 * notes where the vocal is quiet (call and response), clear of its range.
 */
function motifRow(ctx: Ctx, voice: SynthVoice, density: number, opts: { penta?: boolean; gain?: number } = {}): PatternRow {
  const { a, rng } = ctx;
  const scale = opts.penta ? (a.keyMinor ? MINOR_PENTA : MAJOR_PENTA) : a.keyMinor ? MINOR_SCALE : MAJOR_SCALE;
  const centre = inRange(ctx.melodyCentre, voice);
  // Quietest eighth notes of the vocal's bar first.
  const slots = [0, 2, 4, 6, 8, 10, 12, 14].sort((x, y) => ctx.accents[x] - ctx.accents[y] || x - y);
  const perBar = Math.max(1, Math.round(density * (ctx.dense ? 2 : 4)));
  const chosen = slots.slice(0, perBar).sort((x, y) => x - y);
  // One contour for the motif, reused bar to bar on each chord.
  const contour = chosen.map(() => Math.floor(rng() * 5) - 2);
  return tuned(
    voice,
    4,
    (bar) => {
      const chord = ctx.chords[bar % ctx.chords.length];
      const tones = chordTones(chord);
      let degree = 0;
      return chosen.map((step, i) => {
        degree += contour[i];
        // Strong steps take chord tones; the rest wander the scale.
        const pc =
          step % 8 === 0
            ? (chord.root + tones[Math.abs(degree) % tones.length]) % 12
            : (a.keyRoot + scale[((degree % scale.length) + scale.length) % scale.length]) % 12;
        return { step, note: nearestNote(pc, centre) };
      });
    },
    opts.gain,
    0.2,
  );
}

/** Kick steps: the downbeat, then the vocal's strongest syllables among `candidates`. */
function lockedKicks(ctx: Ctx, base: number[], candidates: number[], extra: number): number[] {
  const ranked = candidates
    .filter((s) => !base.includes(s))
    .sort((x, y) => ctx.accents[y] - ctx.accents[x] || x - y);
  const picks = ranked.slice(0, extra).filter((s) => ctx.accents[s] > 0.15);
  // Nothing stands out: fall back to the template's own.
  const chosen = picks.length > 0 ? picks : ranked.slice(0, Math.min(extra, 1));
  return [...base, ...chosen].sort((x, y) => x - y);
}

/** Steps where the vocal is quiet, from `candidates`. */
function quietSteps(ctx: Ctx, candidates: number[], keep: number): number[] {
  return [...candidates]
    .sort((x, y) => ctx.accents[x] - ctx.accents[y] || x - y)
    .slice(0, keep)
    .sort((x, y) => x - y);
}

/** A tom or snare run in the last bar of each line, `lineBars` long. */
function fillRow(ctx: Ctx, voice: "tom" | "snare" | "timpani" | "tabla" | "dholak" | "mridangam"): PatternRow {
  const bars = ctx.lineBars;
  const length = bars * STEPS_PER_BAR;
  const last = (bars - 1) * STEPS_PER_BAR;
  const shape = pick(ctx.rng, [
    [12, 13, 14, 15],
    [10, 12, 14, 15],
    [8, 11, 14],
    [12, 14, 15],
  ]);
  const on = shape.map((s) => last + s);
  const row = synthRow(voice);
  const info = voiceInfo(voice);
  if (!info.tuned) return { ...row, steps: stepsOf(length, on), gain: info.gain * 0.85 };
  // A tuned fill walks down.
  const stepNotes = Array<number | null>(length).fill(null);
  on.forEach((index, i) => (stepNotes[index] = inRange(info.note + 7 - i * 3, voice)));
  return { ...row, steps: stepsOf(length, on), stepNotes, gain: info.gain * 0.85 };
}

// ---------- Styles ----------

interface StyleSpec {
  style: BeatStyle;
  name: string;
  /** The tempo range the style is at home in. */
  tempo: [number, number];
  baseSwing: number;
  /** Extra fit for a take that is…: (sung, dense, minor, syncopated) → bonus. */
  bonus: (a: VocalAnalysis) => number;
  build: (ctx: Ctx) => { rows: PatternRow[]; lead: string; notes: string[] };
}

const STYLES: StyleSpec[] = [
  {
    style: "boomBap",
    name: "Boom bap",
    tempo: [80, 100],
    baseSwing: 0.25,
    bonus: (a) => (a.voicedRatio < 0.45 ? 0.25 : 0) + (a.onsetsPerBeat >= 1.6 ? 0.15 : 0),
    build: (ctx) => {
      const keys = pick(ctx.rng, ["piano", "electricPiano", "strings"] as const);
      const kicks = lockedKicks(ctx, [0], [7, 10, 11, 6], 2);
      const hats = ctx.dense ? [0, 2, 4, 6, 8, 10, 12, 14] : [0, 2, 3, 4, 6, 8, 10, 11, 12, 14];
      return {
        lead: keys,
        notes: ["kick locked to the vocal's strongest syllables"],
        rows: [
          drum("kick", kicks),
          drum("snare", [4, 12]),
          drum("closedHat", hats, 0.45),
          bassRow(ctx, "bass808", () => kicks, 33),
          ...chordRows(ctx, keys, (bar) => (bar % 2 === 0 ? [0] : [0, 10]), 60, { gain: 0.38 }),
          fillRow(ctx, "snare"),
        ],
      };
    },
  },
  {
    style: "trap",
    name: "Trap",
    tempo: [128, 160],
    baseSwing: 0.05,
    bonus: (a) => (a.keyMinor ? 0.15 : 0) + (a.onsetsPerBeat >= 2 ? 0.2 : 0) + a.syncopation * 0.15,
    build: (ctx) => {
      const halfTime = ctx.bpm >= 110;
      const snare = halfTime ? [8] : [4, 12];
      const lead = pick(ctx.rng, ["chime", "synthLead", "flute", "pizzicato", "glockenspiel"] as const);
      const kicks = lockedKicks(ctx, [0], halfTime ? [3, 10, 11, 14] : [6, 7, 10, 11], 2);
      // Rolling sixteenths, thinned where the vocal hits hardest.
      const busy = quietSteps(ctx, [1, 3, 5, 7, 9, 11, 13, 15], ctx.dense ? 3 : 6);
      const hats = [0, 2, 4, 6, 8, 10, 12, 14, ...busy].sort((x, y) => x - y);
      return {
        lead,
        notes: [halfTime ? "half-time snare" : "snare on 2 and 4", "808 follows the chords"],
        rows: [
          drum("kick", kicks),
          bassRow(ctx, "bass808", () => kicks, 31),
          drum("clap", snare, 0.8),
          drum("snare", snare, 0.5),
          drum("closedHat", hats, 0.4),
          drum("openHat", quietSteps(ctx, [6, 14], 1), 0.35),
          motifRow(ctx, lead, 0.6, { penta: true, gain: 0.32 }),
        ],
      };
    },
  },
  {
    style: "lofi",
    name: "Lo-fi",
    tempo: [70, 90],
    baseSwing: 0.4,
    bonus: (a) => (a.onsetsPerBeat < 1.8 ? 0.15 : 0) + (a.voicedRatio >= 0.35 ? 0.1 : 0),
    build: (ctx) => {
      const keys = pick(ctx.rng, ["electricPiano", "piano", "guitar"] as const);
      const kicks = lockedKicks(ctx, [0], [7, 9, 10], 1);
      return {
        lead: keys,
        notes: ["seventh chords", "heavy swing"],
        rows: [
          drum("kick", kicks, 0.75),
          drum("rim", [4, 12], 0.55),
          drum("snare", [12], 0.35),
          drum("shaker", [2, 6, 10, 14], 0.3, 0.3),
          bassRow(ctx, "bass", () => [0, 8], 40, { approach: true }),
          ...chordRows(ctx, keys, (bar) => (bar % 2 === 0 ? [0, 7] : [0]), 60, { seventh: true, gain: 0.32 }),
        ],
      };
    },
  },
  {
    style: "rnb",
    name: "R&B soul",
    tempo: [60, 96],
    baseSwing: 0.15,
    bonus: (a) => (a.voicedRatio >= 0.55 ? 0.3 : 0),
    build: (ctx) => {
      const keys = pick(ctx.rng, ["organ", "electricPiano"] as const);
      const kicks = lockedKicks(ctx, [0], [6, 9, 10, 11], 2);
      return {
        lead: keys,
        notes: ["string pad under the chords", "kick follows the vocal"],
        rows: [
          drum("kick", kicks, 0.8),
          drum("clap", [4, 12], 0.7),
          drum("closedHat", [0, 2, 4, 6, 8, 10, 12, 14, ...quietSteps(ctx, [5, 13], 1)], 0.35),
          bassRow(ctx, "bass", () => kicks, 40, { approach: true }),
          ...chordRows(ctx, keys, () => [0, 10], 60, { seventh: true, gain: 0.26 }),
          tuned("strings", 4, (bar) => [{ step: 0, note: nearestNote(ctx.chords[bar % 4].root, 60) }], 0.25),
        ],
      };
    },
  },
  {
    style: "afro",
    name: "Afro groove",
    tempo: [96, 122],
    baseSwing: 0.1,
    bonus: (a) => a.syncopation * 0.35 + (a.keyMinor ? 0 : 0.1),
    build: (ctx) => {
      const lead = pick(ctx.rng, ["marimba", "guitar", "xylophone"] as const);
      return {
        lead,
        notes: ["tresillo percussion", "syncopated bass"],
        rows: [
          drum("kick", [0, 4, 8, 12], 0.8),
          drum("rim", [3, 6, 11, 14], 0.55),
          drum("shaker", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 0.25, -0.3),
          drum("cowbell", quietSteps(ctx, [0, 3, 6, 10, 12], 3), 0.3, 0.35),
          bassRow(ctx, "bass", () => [0, 3, 7, 10], 40, { fifths: true }),
          motifRow(ctx, lead, 0.9, { penta: true, gain: 0.4 }),
          ...chordRows(ctx, "guitar", () => quietSteps(ctx, [2, 6, 10, 14], 2), 60, { gain: 0.3 }).slice(0, 2),
        ],
      };
    },
  },
  {
    style: "desi",
    name: "Desi groove",
    tempo: [88, 118],
    baseSwing: 0.15,
    bonus: (a) => (a.voicedRatio >= 0.4 ? 0.15 : 0) + (a.keyMinor ? 0.05 : 0.1),
    build: (ctx) => {
      const lead = pick(ctx.rng, ["sitar", "santoor", "bansuri", "shehnai"] as const);
      const tonic = ctx.a.keyRoot;
      return {
        lead,
        notes: ["dhol chaal", "tanpura drone on the tonic"],
        rows: [
          drum("dhol", lockedKicks(ctx, [0, 8], [6, 14, 3, 11], 2), 0.85),
          drum("dholTilli", [4, 12, ...quietSteps(ctx, [3, 7, 11, 15], 2)], 0.55),
          drum("dholak", quietSteps(ctx, [2, 6, 10, 14], 2), 0.6, -0.25),
          drum("manjira", [4, 12], 0.3, 0.35),
          tuned("tanpura", 1, () => [{ step: 0, note: nearestNote(tonic, 48) }, { step: 8, note: nearestNote(tonic + 7, 48) }], 0.32),
          bassRow(ctx, "bayan", () => [0, 10], 41),
          motifRow(ctx, lead, 0.7, { penta: true, gain: 0.4 }),
          fillRow(ctx, "tabla"),
        ],
      };
    },
  },
  {
    style: "cinematic",
    name: "Cinematic",
    tempo: [60, 120],
    baseSwing: 0,
    bonus: (a) => (a.keyMinor ? 0.15 : 0) + (a.voicedRatio >= 0.5 ? 0.15 : 0) + (a.onsetsPerBeat < 1.2 ? 0.1 : 0),
    build: (ctx) => {
      const lead = pick(ctx.rng, ["glockenspiel", "harp", "celesta"] as const);
      return {
        lead: "strings",
        notes: ["timpani on the downbeats", `${voiceInfo(lead).label.toLowerCase()} accents`],
        rows: [
          tuned("timpani", 4, (bar) => {
            const root = ctx.chords[bar % 4].root;
            return [{ step: 0, note: nearestNote(root, 45) }, { step: 8, note: nearestNote(root + 7, 45) }];
          }, 0.65),
          drum("kick", [0, 10], 0.6),
          drum("snare", [12], 0.4),
          ...chordRows(ctx, "strings", () => [0], 60, { gain: 0.3 }),
          bassRow(ctx, "contrabass", () => [0, 8], 36),
          tuned("pizzicato", 4, (bar) => {
            const chord = ctx.chords[bar % 4];
            const tones = chordTones(chord);
            return quietSteps(ctx, [0, 2, 4, 6, 8, 10, 12, 14], ctx.dense ? 4 : 8).map((step, i) => ({
              step,
              note: nearestNote((chord.root + tones[i % 3]) % 12, 62),
            }));
          }, 0.4),
          motifRow(ctx, lead, 0.35, { gain: 0.3 }),
          fillRow(ctx, "timpani"),
        ],
      };
    },
  },
];

/** 0–1: how well a tempo sits in a range, falling off softly outside it. */
function tempoFit(bpm: number, [low, high]: [number, number]): number {
  // Half and double time count too: 140 trap is 70 felt in half.
  const candidates = [bpm, bpm * 2, bpm / 2];
  return Math.max(
    ...candidates.map((t, i) => {
      const penalty = i === 0 ? 1 : 0.8;
      if (t >= low && t <= high) return penalty;
      const distance = t < low ? (low - t) / low : (t - high) / high;
      return penalty * Math.exp(-((distance / 0.12) ** 2));
    }),
  );
}

export interface GenerateOptions {
  /** How many variations, 1 to MAX_VARIATIONS. */
  count: number;
  /** Changes the instruments and details picked; the same seed gives the same beats. */
  seed: number;
  /** A tempo to use instead of the detected one. */
  bpm?: number;
}

/** Up to MAX_VARIATIONS beats for the vocal, best fitting first. */
export function generateBeats(a: VocalAnalysis, options: GenerateOptions): BeatVariation[] {
  const count = Math.max(1, Math.min(MAX_VARIATIONS, Math.round(options.count)));
  const bpm = clampBpm(options.bpm ?? a.bpm);
  const rng = mulberry32(options.seed * 7919 + 17);

  const ranked = STYLES.map((spec) => ({
    spec,
    // Tempo can give 0.7 and the bonuses up to about 0.45; a little chance breaks ties.
    fit: Math.min(1, (tempoFit(bpm, spec.tempo) * 0.7 + spec.bonus(a) + rng() * 0.08) / 1.2),
  })).sort((x, y) => y.fit - x.fit);

  // Always four, one per bar of the cycle: the styles index them by bar % 4.
  // With none found (a spoken vocal, say), the key's own chord fills the cycle.
  const found = a.chords.length > 0 ? a.chords : [{ root: a.keyRoot, minor: a.keyMinor }];
  const chords = Array.from({ length: 4 }, (_, i) => found[i % found.length]);
  const high = a.highNote ?? 67;
  const low = a.lowNote ?? 55;
  // Above the voice if there is room, otherwise below it.
  const melodyCentre = high + 7 <= 88 ? high + 7 : Math.max(48, low - 7);
  const lineBars = a.phraseBars >= 8 ? 8 : a.phraseBars >= 4 ? 4 : a.phraseBars >= 2 ? 2 : 4;

  return ranked.slice(0, count).map(({ spec, fit }) => {
    const ctx: Ctx = {
      a,
      bpm,
      chords,
      accents: a.accents.length === STEPS_PER_BAR ? a.accents : Array(STEPS_PER_BAR).fill(0),
      dense: a.onsetsPerBeat >= 2.2,
      sung: a.voicedRatio >= 0.5,
      melodyCentre,
      lineBars,
      rng,
    };
    const built = spec.build(ctx);
    const rows = built.rows.filter((row) => row.steps.some(Boolean)).slice(0, 12);
    const swing = Math.min(0.6, Math.max(0, spec.baseSwing * 0.6 + a.swing * 0.5));
    const instruments = [...new Set(rows.map((row) => (row.sound.kind === "synth" ? voiceInfo(row.sound.voice).label : row.sound.name)))];
    const leadLabel = voiceInfo(built.lead as SynthVoice).label;
    return {
      id: newPatternId(),
      style: spec.style,
      styleName: `${spec.name} · ${leadLabel}`,
      description: [
        `${chords.map(chordName).join(" – ")}`,
        ...built.notes,
        `fill every ${lineBars} bars at the end of each line`,
      ].join(" · "),
      instruments,
      fit,
      pattern: { bpm, bars: PREVIEW_PATTERN_BARS, swing: Math.round(swing * 100) / 100, rows },
    };
  });
}

/**
 * The analysis with its bar grid moved by `steps` sixteenths, for when the
 * detector put the bar line (or the beat) in the wrong place: the downbeat
 * moves, and the accents move with it.
 */
export function shiftGrid(a: VocalAnalysis, steps: number): VocalAnalysis {
  if (steps === 0) return a;
  const bar = barSeconds(a.bpm);
  const step = bar / STEPS_PER_BAR;
  const downbeatSecs = (((a.downbeatSecs + steps * step) % bar) + bar) % bar;
  const accents = a.accents.map((_, i) => a.accents[(((i + steps) % STEPS_PER_BAR) + STEPS_PER_BAR) % STEPS_PER_BAR]);
  return { ...a, downbeatSecs, accents };
}

/** "+½ beat", "−1 beat", "+1¼ beats"… for a grid shift in sixteenths. */
export function formatShift(steps: number): string {
  if (steps === 0) return "as detected";
  const beats = Math.abs(steps) / 4;
  const whole = Math.floor(beats);
  const fraction = ["", "¼", "½", "¾"][Math.abs(steps) % 4];
  const amount = `${whole > 0 ? whole : ""}${fraction}` || "0";
  return `${steps > 0 ? "+" : "−"}${amount} beat${beats > 1 ? "s" : ""}`;
}

/**
 * Where a beat goes under the vocal: its first bar line, in seconds from the
 * start of the vocal clip. With a tempo other than the detected one the
 * detected grid no longer holds, so the beat simply starts with the first line.
 */
export function beatStartInVocal(a: VocalAnalysis, bpm: number): number {
  if (Math.abs(bpm - a.bpm) < 0.05 || Math.abs(bpm - a.bpm * 2) < 0.1 || Math.abs(bpm * 2 - a.bpm) < 0.1) {
    return a.downbeatSecs;
  }
  return a.phrases[0]?.startSecs ?? 0;
}

/** The pattern stretched to run from its start under the vocal to the vocal's end. */
export function fullLengthPattern(pattern: Pattern, a: VocalAnalysis): Pattern {
  const start = beatStartInVocal(a, pattern.bpm);
  const bars = Math.ceil((a.durationSecs - start) / barSeconds(pattern.bpm) - 1e-6);
  return { ...pattern, bars: Math.max(1, Math.min(MAX_PATTERN_BARS, bars)) };
}

/**
 * Where in the vocal to start the preview: at the start of the four-bar chord
 * cycle the first line falls in, so the loop has the voice in it and the
 * chords line up as they will in the full beat. Can be before zero for a pickup.
 */
export function previewStartInVocal(a: VocalAnalysis, bpm: number): number {
  const start = beatStartInVocal(a, bpm);
  const first = a.phrases[0]?.startSecs ?? start;
  const cycle = 4 * barSeconds(bpm);
  // A line that starts up to a beat early is a pickup into that cycle, not
  // part of the one before.
  const pickup = barSeconds(bpm) / 4;
  return start + Math.floor((first - start + pickup) / cycle) * cycle;
}
