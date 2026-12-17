/**
 * Chord progressions and an arpeggiator for the pattern editor.
 *
 * A pattern row plays one note per step, so a chord becomes a stack of rows
 * (one per chord tone) and an arpeggio a single row that walks the chord.
 */
import type { PatternRow, RowSound, SynthVoice } from "../types";
import { newRowId, STEPS_PER_BAR, voiceInfo } from "./beat";
import { synthPreset } from "./synthPatch";

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export interface Key {
  /** Pitch class, 0 = C. */
  root: number;
  minor: boolean;
}

export type Quality = "major" | "minor" | "dim" | "sus2" | "sus4";

export interface ChordSpec {
  /** Pitch class, 0 = C. */
  root: number;
  quality: Quality;
  /** null: a triad; "minor": a flat seventh (as in C7, Am7); "major": a major seventh (Cmaj7). */
  seventh: "minor" | "major" | null;
}

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];

const scaleOf = (key: Key) => (key.minor ? MINOR_SCALE : MAJOR_SCALE);
const pc = (n: number) => ((n % 12) + 12) % 12;

// ---------- Progressions ----------

export interface Progression {
  id: string;
  label: string;
  /** Roman numerals, as typed into the progression field. */
  text: string;
}

export const PROGRESSIONS: Record<"major" | "minor", Progression[]> = {
  major: [
    { id: "anthem", label: "Anthem (I V vi IV)", text: "I V vi IV" },
    { id: "emotional", label: "Emotional (vi IV I V)", text: "vi IV I V" },
    { id: "future", label: "Future bass (IV V iii vi)", text: "IV V iii vi" },
    { id: "uplift", label: "Uplifting (I IV vi V)", text: "I IV vi V" },
    { id: "doowop", label: "Classic (I vi IV V)", text: "I vi IV V" },
  ],
  minor: [
    { id: "epic", label: "Epic trance (i VI III VII)", text: "i VI III VII" },
    { id: "dark", label: "Dark house (i VII VI VII)", text: "i VII VI VII" },
    { id: "drama", label: "Drama (i iv VI V)", text: "i iv VI V" },
    { id: "deep", label: "Deep (i VI iv v)", text: "i VI iv v" },
    { id: "rise", label: "Rising (i III VII VI)", text: "i III VII VI" },
  ],
};

const ROMANS = ["i", "ii", "iii", "iv", "v", "vi", "vii"];

function suffixOf(text: string): { quality?: Quality; seventh: ChordSpec["seventh"] } | null {
  let rest = text;
  let quality: Quality | undefined;
  let seventh: ChordSpec["seventh"] = null;
  const take = (pattern: RegExp) => {
    const match = pattern.exec(rest);
    if (!match) return false;
    rest = rest.slice(match[0].length);
    return true;
  };
  if (take(/^(dim|°|o)/)) quality = "dim";
  else if (take(/^sus2/)) quality = "sus2";
  else if (take(/^sus4?/)) quality = "sus4";
  else if (take(/^(min|m|-)(?!aj)/)) quality = "minor";
  if (take(/^(maj7|M7|Δ7?)/)) seventh = "major";
  else if (take(/^7/)) seventh = "minor";
  return rest === "" ? { quality, seventh } : null;
}

/** Reads one chord: a name such as "Am", "F#m7", "Cmaj7", or a numeral such as "vi", "bVII", "V7". */
export function parseChord(token: string, key: Key): ChordSpec | null {
  const named = /^([A-G])(#|b)?(.*)$/.exec(token);
  if (named) {
    const root = pc(NOTE_NAMES.indexOf(named[1]) + (named[2] === "#" ? 1 : named[2] === "b" ? -1 : 0));
    const suffix = suffixOf(named[3]);
    if (!suffix) return null;
    return { root, quality: suffix.quality ?? "major", seventh: suffix.seventh };
  }
  const roman = /^(b|#)?(vii|iii|vi|iv|ii|v|i)(.*)$/i.exec(token);
  if (!roman) return null;
  const numeral = roman[2];
  // Mixed case ("Iv") is not a numeral.
  const upper = numeral === numeral.toUpperCase();
  if (!upper && numeral !== numeral.toLowerCase()) return null;
  const degree = ROMANS.indexOf(numeral.toLowerCase());
  const shift = roman[1] === "b" ? -1 : roman[1] === "#" ? 1 : 0;
  const suffix = suffixOf(roman[3]);
  if (!suffix) return null;
  return {
    root: pc(key.root + scaleOf(key)[degree] + shift),
    quality: suffix.quality ?? (upper ? "major" : "minor"),
    seventh: suffix.seventh,
  };
}

/** Reads a progression: chords separated by spaces, commas, dashes or bars. Null if any can't be read. */
export function parseProgression(text: string, key: Key): ChordSpec[] | null {
  const tokens = text
    .split(/[\s,|]+|\s*[–—-]\s+|\s+[–—-]\s*/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const chords: ChordSpec[] = [];
  for (const token of tokens) {
    const chord = parseChord(token, key);
    if (!chord) return null;
    chords.push(chord);
  }
  return chords;
}

export function chordLabel(chord: ChordSpec): string {
  const name = NOTE_NAMES[chord.root];
  const quality = { major: "", minor: "m", dim: "dim", sus2: "sus2", sus4: "sus4" }[chord.quality];
  const seventh = chord.seventh === "major" ? "maj7" : chord.seventh === "minor" ? "7" : "";
  return `${name}${quality}${seventh}`;
}

/** Adds the seventh the key would give each chord that has none. */
export function withSevenths(chords: ChordSpec[], key: Key): ChordSpec[] {
  const scale = scaleOf(key);
  return chords.map((chord) => {
    if (chord.seventh) return chord;
    const degree = scale.findIndex((step) => pc(key.root + step) === chord.root);
    if (degree < 0) return { ...chord, seventh: "minor" };
    const seventh = pc(scale[(degree + 6) % 7] - scale[degree]);
    return { ...chord, seventh: seventh === 11 ? "major" : "minor" };
  });
}

/** The chord's notes above its root, in semitones. */
export function chordIntervals(chord: ChordSpec): number[] {
  const triad = {
    major: [0, 4, 7],
    minor: [0, 3, 7],
    dim: [0, 3, 6],
    sus2: [0, 2, 7],
    sus4: [0, 5, 7],
  }[chord.quality];
  if (chord.seventh === "minor") return [...triad, chord.quality === "dim" ? 9 : 10];
  if (chord.seventh === "major") return [...triad, 11];
  return triad;
}

// ---------- Voicing ----------

/** The note of pitch class `p` nearest to `near`. */
export function nearestNote(p: number, near: number): number {
  const below = near - pc(near - p);
  return near - below > 6 ? below + 12 : below;
}

/** Every inversion of the chord, its lowest note near `centre`. */
function candidates(chord: ChordSpec, centre: number): number[][] {
  const pcs = chordIntervals(chord).map((i) => pc(chord.root + i));
  const out: number[][] = [];
  for (let inversion = 0; inversion < pcs.length; inversion++) {
    const order = [...pcs.slice(inversion), ...pcs.slice(0, inversion)];
    for (const shift of [-12, 0]) {
      const notes = [nearestNote(order[0], centre - 4) + shift];
      for (const p of order.slice(1)) {
        let n = notes[notes.length - 1] + 1;
        while (pc(n) !== p) n++;
        notes.push(n);
      }
      out.push(notes);
    }
  }
  return out;
}

const mean = (notes: number[]) => notes.reduce((a, b) => a + b, 0) / notes.length;

/**
 * Voices each chord near `centre`, choosing the inversion that moves least
 * from the chord before, the way a keyboard player would.
 */
export function voiceLead(chords: ChordSpec[], centre: number): number[][] {
  const voiced: number[][] = [];
  for (const chord of chords) {
    const prev = voiced[voiced.length - 1];
    let best: number[] = [];
    let bestCost = Infinity;
    for (const notes of candidates(chord, centre)) {
      const drift = Math.abs(mean(notes) - centre);
      const movement =
        prev && prev.length === notes.length
          ? notes.reduce((sum, n, i) => sum + Math.abs(n - prev[i]), 0)
          : prev
            ? Math.abs(mean(notes) - mean(prev)) * notes.length
            : 0;
      const cost = movement + drift * (prev ? 0.5 : 1);
      if (cost < bestCost) {
        bestCost = cost;
        best = notes;
      }
    }
    voiced.push(best);
  }
  return voiced;
}

// ---------- Sounds ----------

/** A sound offered by the chord tool, with what a row of it starts with. */
export interface ToolSound {
  /** As in the pattern editor's sound menu: a voice, or "analog:" + preset id. */
  value: string;
  label: string;
  sound: RowSound;
  note: number;
  gain: number;
  choke: boolean;
  range: [number, number];
}

export function toolSound(value: string): ToolSound | null {
  if (value.startsWith("analog:")) {
    const preset = synthPreset(value.slice("analog:".length));
    if (!preset) return null;
    return {
      value,
      label: preset.label,
      sound: { kind: "analog", patch: preset.patch },
      note: preset.note,
      gain: preset.gain,
      choke: preset.choke,
      range: preset.range,
    };
  }
  const info = voiceInfo(value as SynthVoice);
  if (!info || !info.tuned) return null;
  return {
    value,
    label: info.label,
    sound: { kind: "synth", voice: info.voice },
    note: info.note,
    gain: info.gain,
    choke: info.choke,
    range: info.range,
  };
}

function intoRange(note: number, [low, high]: [number, number]): number {
  let n = note;
  while (n < low) n += 12;
  while (n > high) n -= 12;
  return n;
}

// ---------- Rhythms and arpeggios ----------

export type ChordRhythm = "hold" | "beats" | "offbeat" | "eighths" | "pump";

export const CHORD_RHYTHMS: { value: ChordRhythm; label: string }[] = [
  { value: "hold", label: "Held (pads)" },
  { value: "beats", label: "On every beat" },
  { value: "offbeat", label: "Off-beat stabs (house)" },
  { value: "pump", label: "3-3-2 stabs (trance)" },
  { value: "eighths", label: "Eighths" },
];

/** Whether a chord row hits at this step: `inChord` from the chord's start, `inBar` from the bar's. */
function chordHits(rhythm: ChordRhythm, inChord: number, inBar: number): boolean {
  switch (rhythm) {
    case "hold":
      return inChord === 0;
    case "beats":
      return inBar % 4 === 0;
    case "offbeat":
      return inBar % 4 === 2;
    case "eighths":
      return inBar % 2 === 0;
    case "pump":
      return [0, 3, 6, 8, 11, 14].includes(inBar);
  }
}

export type ArpPattern = "up" | "down" | "upDown" | "random" | "pinky";

export const ARP_PATTERNS: { value: ArpPattern; label: string }[] = [
  { value: "up", label: "Up" },
  { value: "down", label: "Down" },
  { value: "upDown", label: "Up and down" },
  { value: "pinky", label: "Root and climb" },
  { value: "random", label: "Random" },
];

export const ARP_RATES: { value: number; label: string }[] = [
  { value: 1, label: "1/16" },
  { value: 2, label: "1/8" },
  { value: 4, label: "1/4" },
];

/** A seeded random, so the same settings make the same arpeggio. */
function rng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** The order an arpeggio plays a chord's notes in, `octaves` deep. */
export function arpSequence(notes: number[], pattern: ArpPattern, octaves: number, seed = 1): number[] {
  const pool: number[] = [];
  for (let o = 0; o < octaves; o++) pool.push(...notes.map((n) => n + 12 * o));
  pool.sort((a, b) => a - b);
  switch (pattern) {
    case "up":
      return pool;
    case "down":
      return [...pool].reverse();
    case "upDown":
      return pool.length > 2 ? [...pool, ...pool.slice(1, -1).reverse()] : pool;
    case "pinky":
      // The bottom note between each of the others: 1 2 1 3 1 4…
      return pool.slice(1).flatMap((n) => [pool[0], n]);
    case "random": {
      const random = rng(seed);
      const out: number[] = [];
      for (let i = 0; i < 16; i++) {
        let n = pool[Math.floor(random() * pool.length)];
        if (pool.length > 1 && n === out[out.length - 1]) n = pool[(pool.indexOf(n) + 1) % pool.length];
        out.push(n);
      }
      return out;
    }
  }
}

// ---------- Building rows ----------

export interface ChordToolSettings {
  chords: ChordSpec[];
  /** How long each chord lasts, in sixteenth steps: 8, 16 or 32. */
  stepsPerChord: number;
  sound: string;
  mode: "chords" | "arp";
  rhythm: ChordRhythm;
  arpPattern: ArpPattern;
  /** Sixteenths between arpeggio notes. */
  arpRate: number;
  arpOctaves: number;
  /** A row of the chords' roots, on this sound, or null for none. */
  bass: string | null;
}

function emptyRow(tool: ToolSound, length: number, gain: number): PatternRow {
  return {
    id: newRowId(),
    sound: tool.sound,
    steps: Array<boolean>(length).fill(false),
    stepNotes: Array<number | null>(length).fill(null),
    gain,
    note: tool.note,
    choke: tool.choke,
    muted: false,
  };
}

/** The rows the tool adds, and how many bars they run. */
export function buildRows(settings: ChordToolSettings): { rows: PatternRow[]; bars: number } {
  const tool = toolSound(settings.sound);
  if (!tool || settings.chords.length === 0) return { rows: [], bars: 0 };
  const span = settings.stepsPerChord;
  const length = Math.max(STEPS_PER_BAR, Math.ceil((settings.chords.length * span) / STEPS_PER_BAR) * STEPS_PER_BAR);
  const total = settings.chords.length * span;
  const voiced = voiceLead(settings.chords, tool.note).map((notes) => {
    // Keep the whole chord in the sound's range, moving it by octaves together.
    const shift = intoRange(notes[0], tool.range) - notes[0];
    return notes.map((n) => n + shift);
  });

  const rows: PatternRow[] = [];
  if (settings.mode === "chords") {
    const voices = Math.max(...voiced.map((notes) => notes.length));
    // Spread the level across the stack, so a chord is about as loud as one note row.
    const gain = Math.round(tool.gain * (voices > 3 ? 0.6 : 0.7) * 100) / 100;
    for (let v = 0; v < voices; v++) rows.push(emptyRow(tool, length, gain));
    for (let s = 0; s < total; s++) {
      const chord = Math.floor(s / span);
      if (!chordHits(settings.rhythm, s % span, s % STEPS_PER_BAR)) continue;
      voiced[chord].forEach((note, v) => {
        rows[v].steps[s] = true;
        rows[v].stepNotes![s] = note;
      });
    }
    // A held synth chord rings for the chord's length and no further.
    if (settings.rhythm === "hold") {
      for (const row of rows) {
        if (row.sound.kind === "analog") row.sound = { kind: "analog", patch: { ...row.sound.patch, length: span } };
      }
    }
  } else {
    const row = emptyRow(tool, length, tool.gain);
    const rate = Math.max(1, settings.arpRate);
    for (let s = 0; s < total; s++) {
      const chord = Math.floor(s / span);
      const inChord = s % span;
      if (inChord % rate !== 0) continue;
      const sequence = arpSequence(voiced[chord], settings.arpPattern, settings.arpOctaves, chord + 1);
      const note = intoRange(sequence[(inChord / rate) % sequence.length], tool.range);
      row.steps[s] = true;
      row.stepNotes![s] = note;
    }
    rows.push(row);
  }

  if (settings.bass) {
    const bass = toolSound(settings.bass);
    if (bass) {
      const row = emptyRow(bass, length, bass.gain);
      settings.chords.forEach((chord, i) => {
        const s = i * span;
        row.steps[s] = true;
        row.stepNotes![s] = intoRange(nearestNote(chord.root, bass.note), bass.range);
      });
      // A synth bass holds each root until the next chord.
      if (row.sound.kind === "analog") row.sound = { kind: "analog", patch: { ...row.sound.patch, length: span } };
      rows.push(row);
    }
  }

  for (const row of rows) row.note = row.stepNotes!.find((n) => n !== null) ?? row.note;
  return { rows, bars: length / STEPS_PER_BAR };
}
