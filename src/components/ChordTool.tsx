import { useMemo, useState } from "react";

import { VOICE_GROUPS } from "../lib/beat";
import {
  ARP_PATTERNS,
  ARP_RATES,
  buildRows,
  CHORD_RHYTHMS,
  chordLabel,
  NOTE_NAMES,
  parseProgression,
  PROGRESSIONS,
  withSevenths,
  type ArpPattern,
  type ChordRhythm,
  type Key,
} from "../lib/chords";
import { SYNTH_PRESETS } from "../lib/synthPatch";
import type { PatternRow } from "../types";

interface Props {
  /** How many more rows the pattern can take. */
  room: number;
  onAdd: (rows: PatternRow[], bars: number) => void;
  onClose: () => void;
}

const LENGTHS = [
  { value: 8, label: "½ bar" },
  { value: 16, label: "1 bar" },
  { value: 32, label: "2 bars" },
];

const BASS_IDS = new Set(["reese", "sub", "acid"]);
const BASS_VOICES = new Set(["bass808", "bass"]);

/** The sounds a chord or arpeggio can be played on: the EDM synths and the tuned instruments. */
function SoundOptions({ bass }: { bass: boolean }) {
  return (
    <>
      <optgroup label="Synth (EDM)">
        {SYNTH_PRESETS.filter((p) => BASS_IDS.has(p.id) === bass).map((p) => (
          <option key={p.id} value={`analog:${p.id}`}>
            {p.label}
          </option>
        ))}
      </optgroup>
      {VOICE_GROUPS.filter(({ group }) => group !== "Drums" || bass).map(({ group, voices }) => {
        const tuned = voices.filter((v) => v.tuned && v.voice !== "tom" && BASS_VOICES.has(v.voice) === bass);
        return tuned.length ? (
          <optgroup key={group} label={group}>
            {tuned.map((v) => (
              <option key={v.voice} value={v.voice}>
                {v.label}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
    </>
  );
}

/**
 * Writes a chord progression into the pattern: stacked chord rows, or an
 * arpeggio, with a bass on the roots if wanted.
 */
export function ChordTool({ room, onAdd, onClose }: Props) {
  const [key, setKey] = useState<Key>({ root: 9, minor: true });
  const [text, setText] = useState(PROGRESSIONS.minor[0].text);
  const [stepsPerChord, setStepsPerChord] = useState(16);
  const [sevenths, setSevenths] = useState(false);
  const [mode, setMode] = useState<"chords" | "arp">("chords");
  const [chordSound, setChordSound] = useState("analog:pad");
  const [arpSound, setArpSound] = useState("analog:pluck");
  const [rhythm, setRhythm] = useState<ChordRhythm>("hold");
  const [arpPattern, setArpPattern] = useState<ArpPattern>("up");
  const [arpRate, setArpRate] = useState(1);
  const [arpOctaves, setArpOctaves] = useState(2);
  const [bass, setBass] = useState<string | null>(null);

  const parsed = useMemo(() => parseProgression(text, key), [text, key]);
  const chords = parsed && sevenths ? withSevenths(parsed, key) : parsed;
  const result = chords
    ? buildRows({
        chords,
        stepsPerChord,
        sound: mode === "chords" ? chordSound : arpSound,
        mode,
        rhythm,
        arpPattern,
        arpRate,
        arpOctaves,
        bass,
      })
    : null;
  const fits = result !== null && result.rows.length > 0 && result.rows.length <= room;
  const presets = PROGRESSIONS[key.minor ? "minor" : "major"];
  const preset = presets.find((p) => p.text === text.trim());

  /** Switching between major and minor swaps in that mode's first progression, unless one was typed. */
  const changeKey = (next: Key) => {
    if (next.minor !== key.minor && (preset || !text.trim())) {
      setText(PROGRESSIONS[next.minor ? "minor" : "major"][0].text);
    }
    setKey(next);
  };

  return (
    <div className="chords" role="group" aria-label="Chords and arpeggios">
      <div className="chords__line">
        <span className="synth__heading">Key</span>
        <select
          value={key.root}
          onChange={(event) => changeKey({ ...key, root: Number(event.target.value) })}
          aria-label="Key"
        >
          {NOTE_NAMES.map((name, root) => (
            <option key={name} value={root}>
              {name}
            </option>
          ))}
        </select>
        <select
          value={key.minor ? "minor" : "major"}
          onChange={(event) => changeKey({ ...key, minor: event.target.value === "minor" })}
          aria-label="Major or minor"
        >
          <option value="minor">minor</option>
          <option value="major">major</option>
        </select>

        <span className="synth__heading">Progression</span>
        <select
          value={preset?.id ?? ""}
          onChange={(event) => {
            const chosen = presets.find((p) => p.id === event.target.value);
            if (chosen) setText(chosen.text);
          }}
          aria-label="Progression"
        >
          {!preset && <option value="">Your own</option>}
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <input
          type="text"
          className={`chords__text${parsed ? "" : " chords__text--invalid"}`}
          value={text}
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
          title="Type numerals (I V vi IV, bVII) or chord names (Am F C G, Cmaj7, Dsus4), separated by spaces"
          aria-label="Chords"
        />
        <label className="chords__check" title="Add each chord's seventh from the key, for a richer, jazzier sound">
          <input type="checkbox" checked={sevenths} onChange={(event) => setSevenths(event.target.checked)} />
          7ths
        </label>
        <button type="button" className="modal__close chords__close" onClick={onClose} aria-label="Close chords">
          ×
        </button>
      </div>

      <div className="chords__names" aria-live="polite">
        {chords ? (
          chords.map((chord, i) => (
            <span key={i} className="chords__chip">
              {chordLabel(chord)}
            </span>
          ))
        ) : (
          <span className="chords__error">Can't read that: try numerals like “i VI III VII” or names like “Am F C G”.</span>
        )}
      </div>

      <div className="chords__line">
        <span className="synth__heading">Each chord</span>
        <select value={stepsPerChord} onChange={(event) => setStepsPerChord(Number(event.target.value))} aria-label="Chord length">
          {LENGTHS.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>

        <div className="pattern__mode" role="radiogroup" aria-label="Chords or arpeggio">
          <button
            type="button"
            className={`btn btn--small${mode === "chords" ? " pattern__mode--on" : ""}`}
            onClick={() => setMode("chords")}
            aria-pressed={mode === "chords"}
            title="Whole chords: a row per note of the chord"
          >
            Chords
          </button>
          <button
            type="button"
            className={`btn btn--small${mode === "arp" ? " pattern__mode--on" : ""}`}
            onClick={() => setMode("arp")}
            aria-pressed={mode === "arp"}
            title="An arpeggio: the chord's notes one at a time, in a single row"
          >
            Arpeggio
          </button>
        </div>

        {mode === "chords" ? (
          <>
            <select value={chordSound} onChange={(event) => setChordSound(event.target.value)} aria-label="Chord sound">
              <SoundOptions bass={false} />
            </select>
            <select
              value={rhythm}
              onChange={(event) => {
                const next = event.target.value as ChordRhythm;
                setRhythm(next);
                // A slow pad smears short stabs, and a stab can't hold: swap to the one that suits.
                if (next !== "hold" && chordSound === "analog:pad") setChordSound("analog:stab");
                if (next === "hold" && chordSound === "analog:stab") setChordSound("analog:pad");
              }}
              aria-label="Rhythm"
            >
              {CHORD_RHYTHMS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </>
        ) : (
          <>
            <select value={arpSound} onChange={(event) => setArpSound(event.target.value)} aria-label="Arpeggio sound">
              <SoundOptions bass={false} />
            </select>
            <select value={arpPattern} onChange={(event) => setArpPattern(event.target.value as ArpPattern)} aria-label="Arpeggio pattern">
              {ARP_PATTERNS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            <select value={arpRate} onChange={(event) => setArpRate(Number(event.target.value))} aria-label="Arpeggio speed">
              {ARP_RATES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label} notes
                </option>
              ))}
            </select>
            <select value={arpOctaves} onChange={(event) => setArpOctaves(Number(event.target.value))} aria-label="Octaves">
              {[1, 2, 3].map((o) => (
                <option key={o} value={o}>
                  {o} octave{o > 1 ? "s" : ""}
                </option>
              ))}
            </select>
          </>
        )}

        <label className="chords__check" title="Add a row playing each chord's root, held for the chord">
          <input
            type="checkbox"
            checked={bass !== null}
            onChange={(event) => setBass(event.target.checked ? "analog:sub" : null)}
          />
          Bass
        </label>
        {bass !== null && (
          <select value={bass} onChange={(event) => setBass(event.target.value)} aria-label="Bass sound">
            <SoundOptions bass />
          </select>
        )}

        <button
          type="button"
          className="btn btn--small btn--primary chords__add"
          disabled={!fits}
          onClick={() => result && onAdd(result.rows, result.bars)}
          title={
            result && result.rows.length > room
              ? `Needs ${result.rows.length} rows; the pattern has room for ${room}`
              : "Add these rows to the pattern"
          }
        >
          + Add {result?.rows.length ?? 0} row{result?.rows.length === 1 ? "" : "s"}
          {result ? ` · ${result.bars} bar${result.bars === 1 ? "" : "s"}` : ""}
        </button>
      </div>
      {result && result.rows.length > room && (
        <p className="chords__error">
          That needs {result.rows.length} rows and the pattern has room for {room}. Remove a row, turn off the bass, or
          use an arpeggio.
        </p>
      )}
    </div>
  );
}
