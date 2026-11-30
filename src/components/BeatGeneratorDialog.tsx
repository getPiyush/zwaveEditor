import { useEffect, useMemo, useRef, useState } from "react";

import { analyzeVocal, previewBeatWithVocal, stopPatternPreview } from "../lib/api";
import { clampBpm, MAX_BPM, MIN_BPM, noteName, soundLabel, STEPS_PER_BAR } from "../lib/beat";
import {
  beatStartInVocal,
  chordName,
  deliveryName,
  flowName,
  formatShift,
  fullLengthPattern,
  generateBeats,
  keyName,
  MAX_VARIATIONS,
  previewStartInVocal,
  shiftGrid,
} from "../lib/beatGen";
import type { BeatVariation } from "../lib/beatGen";
import { formatTime } from "../lib/format";
import type { Pattern, Track, VocalAnalysis } from "../types";

interface Props {
  /** The vocal track the beat is made for. */
  track: Track;
  /** The session tempo, to say whether adding the beat changes it. */
  sessionBpm: number;
  /**
   * Adds the chosen beat as a track starting `offset` seconds into the
   * session, keeping its pattern in the project.
   */
  onAdd: (beat: { pattern: Pattern; name: string; offset: number; setTempo: boolean }) => Promise<void>;
  onClose: () => void;
}

const COUNT_OPTIONS = Array.from({ length: MAX_VARIATIONS }, (_, i) => i + 1);

export function BeatGeneratorDialog({ track, sessionBpm, onAdd, onClose }: Props) {
  const clipId = track.clip.id;
  const [detected, setDetected] = useState<VocalAnalysis | null>(null);
  // Sixteenths the bar grid is moved by, when the detected one is off.
  const [gridShift, setGridShift] = useState(0);
  const analysis = useMemo(() => detected && shiftGrid(detected, gridShift), [detected, gridShift]);
  const [error, setError] = useState<string | null>(null);
  const [bpm, setBpm] = useState<number | null>(null);
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const [count, setCount] = useState(MAX_VARIATIONS);
  const [seed, setSeed] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [withVocal, setWithVocal] = useState(true);
  const [setTempo, setSetTempo] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setDetected(null);
    setGridShift(0);
    setError(null);
    analyzeVocal(clipId)
      .then((found) => {
        if (!active) return;
        setDetected(found);
        setBpm(found.bpm);
      })
      .catch((err) => active && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      active = false;
    };
  }, [clipId]);

  const variations = useMemo<BeatVariation[]>(
    () => (analysis && bpm !== null ? generateBeats(analysis, { count, seed, bpm }) : []),
    [analysis, bpm, count, seed],
  );

  // A fresh set selects its best fit, and anything playing stops.
  useEffect(() => {
    setSelectedId(variations[0]?.id ?? null);
    setPreviewingId(null);
    void stopPatternPreview().catch(() => {});
  }, [variations]);

  // The loop stops when the dialog goes.
  useEffect(() => () => void stopPatternPreview().catch(() => {}), []);

  const previewing = variations.find((v) => v.id === previewingId);
  const previewRequest = useRef(0);
  useEffect(() => {
    if (!previewing || !analysis) return;
    const request = ++previewRequest.current;
    const vocal = withVocal
      ? { clipId, startSecs: previewStartInVocal(analysis, previewing.pattern.bpm), gain: track.gain }
      : null;
    previewBeatWithVocal(previewing.pattern, vocal).catch((err) => {
      if (request !== previewRequest.current) return;
      setPreviewingId(null);
      setError(err instanceof Error ? err.message : String(err));
    });
  }, [previewing, withVocal, analysis, clipId, track.gain]);

  const togglePreview = (variation: BeatVariation) => {
    setSelectedId(variation.id);
    if (previewingId === variation.id) {
      setPreviewingId(null);
      void stopPatternPreview().catch(() => {});
    } else {
      setPreviewingId(variation.id);
    }
  };

  const commitBpm = () => {
    if (bpmDraft === null) return;
    const value = Number(bpmDraft);
    if (bpmDraft.trim() !== "" && Number.isFinite(value)) setBpm(clampBpm(value));
    setBpmDraft(null);
  };

  const selected = variations.find((v) => v.id === selectedId);

  const add = async () => {
    if (!selected || !analysis) return;
    setBusy(true);
    setError(null);
    try {
      await stopPatternPreview().catch(() => {});
      setPreviewingId(null);
      const pattern = fullLengthPattern(selected.pattern, analysis);
      const vocalName = track.clip.name.replace(/\.[^.]+$/, "");
      await onAdd({
        pattern,
        name: `${selected.styleName} for ${vocalName} · ${pattern.bpm} BPM`,
        offset: track.offset + beatStartInVocal(analysis, pattern.bpm),
        setTempo,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const tempoDiffers = bpm !== null && Math.abs(bpm - sessionBpm) >= 0.05;

  return (
    <div className="modal__backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal__content beatgen" role="dialog" aria-label="Beat generator">
        <div className="modal__header">
          <h2>Beat generator</h2>
          <button className="modal__close" onClick={onClose} aria-label="Close" disabled={busy}>
            ×
          </button>
        </div>
        <div className="modal__body">
          <p className="beatgen__subtitle">
            Vocal: <strong>{track.clip.name}</strong> · {formatTime(track.clip.durationSecs)}
          </p>

          {!analysis && !error && (
            <p className="beatgen__status" role="status">
              <span className="beatgen__spinner" aria-hidden /> Analysing the vocal: tempo, rhythm,
              key and lines…
            </p>
          )}

          {error && <p className="modal__error">{error}</p>}

          {analysis && bpm !== null && (
            <>
              <AnalysisSummary analysis={analysis} />

              <div className="beatgen__controls">
                <label className="beatgen__control">
                  Tempo
                  <input
                    type="number"
                    min={MIN_BPM}
                    max={MAX_BPM}
                    step={0.1}
                    value={bpmDraft ?? String(bpm)}
                    onChange={(e) => setBpmDraft(e.target.value)}
                    onBlur={commitBpm}
                    onKeyDown={(e) => e.key === "Enter" && commitBpm()}
                    aria-label="Beat tempo in BPM"
                  />
                  BPM
                </label>
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => setBpm(clampBpm(bpm / 2))}
                  disabled={bpm / 2 < MIN_BPM}
                  title="Half time"
                >
                  ½×
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => setBpm(clampBpm(bpm * 2))}
                  disabled={bpm * 2 > MAX_BPM}
                  title="Double time"
                >
                  2×
                </button>
                {Math.abs(bpm - analysis.bpm) >= 0.05 && (
                  <button type="button" className="btn btn--small" onClick={() => setBpm(analysis.bpm)}>
                    Detected {analysis.bpm}
                  </button>
                )}
                <label className="beatgen__control">
                  Variations
                  <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
                    {COUNT_OPTIONS.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="btn btn--small" onClick={() => setSeed((s) => s + 1)}>
                  ↻ Regenerate
                </button>
              </div>

              <div className="beatgen__controls">
                <span className="beatgen__control" title="Moves where the beat's bars start under the vocal">
                  Grid {formatShift(gridShift)}
                </span>
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => setGridShift((s) => Math.max(-8, s - 2))}
                  disabled={gridShift <= -8}
                >
                  ◀ ½ beat
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => setGridShift((s) => Math.min(8, s + 2))}
                  disabled={gridShift >= 8}
                >
                  ½ beat ▶
                </button>
                {gridShift !== 0 && (
                  <button type="button" className="btn btn--small" onClick={() => setGridShift(0)}>
                    Reset
                  </button>
                )}
                <span className="beatgen__control-hint">
                  If the preview feels off the beat, shift the grid by half a beat.
                </span>
              </div>

              <ul className="beatgen__list" role="radiogroup" aria-label="Beat variations">
                {variations.map((variation, index) => {
                  const isSelected = variation.id === selectedId;
                  const isPlaying = variation.id === previewingId;
                  return (
                    <li
                      key={variation.id}
                      className={`beatgen__card${isSelected ? " beatgen__card--selected" : ""}`}
                      onClick={() => setSelectedId(variation.id)}
                    >
                      <div className="beatgen__card-head">
                        <input
                          type="radio"
                          name="beat-variation"
                          checked={isSelected}
                          onChange={() => setSelectedId(variation.id)}
                          aria-label={`Select ${variation.styleName}`}
                        />
                        <div className="beatgen__card-title">
                          <strong>
                            {index + 1}. {variation.styleName}
                          </strong>
                          <span className="beatgen__fit" title="How well the style suits the vocal">
                            {Math.round(variation.fit * 100)}% fit
                          </span>
                        </div>
                        <button
                          type="button"
                          className={`btn btn--small${isPlaying ? " btn--primary" : ""}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePreview(variation);
                          }}
                          aria-pressed={isPlaying}
                        >
                          {isPlaying ? "■ Stop" : "▶ Preview"}
                        </button>
                      </div>
                      <p className="beatgen__desc">{variation.description}</p>
                      <p className="beatgen__instruments">{variation.instruments.join(", ")}</p>
                      <MiniGrid pattern={variation.pattern} />
                    </li>
                  );
                })}
              </ul>

              <div className="beatgen__options">
                <label>
                  <input type="checkbox" checked={withVocal} onChange={(e) => setWithVocal(e.target.checked)} />
                  Preview with the vocal
                </label>
                {tempoDiffers && (
                  <label>
                    <input type="checkbox" checked={setTempo} onChange={(e) => setSetTempo(e.target.checked)} />
                    Set the session tempo to {bpm} BPM (now {sessionBpm})
                  </label>
                )}
              </div>
              <p className="modal__hint">
                The beat is added as its own track, lined up under the vocal's first bar and long enough
                to cover it. It is kept in the project's patterns, so ▦ opens it in the pattern editor.
              </p>
            </>
          )}

          <div className="beatgen__footer">
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void add()}
              disabled={busy || !selected}
            >
              {busy ? "Rendering…" : "Add selected beat"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function AnalysisSummary({ analysis: a }: { analysis: VocalAnalysis }) {
  const range =
    a.lowNote !== null && a.highNote !== null
      ? `${noteName(Math.round(a.lowNote))}–${noteName(Math.round(a.highNote))}`
      : "no clear pitch";
  return (
    <div className="beatgen__analysis">
      <dl className="beatgen__facts">
        <div>
          <dt>Tempo</dt>
          <dd>
            {a.bpm} BPM{a.tempoConfidence < 0.3 ? " (unsure)" : ""}
          </dd>
        </div>
        <div>
          <dt>Key</dt>
          <dd>
            {keyName(a.keyRoot, a.keyMinor)}
            {a.keyConfidence < 0.25 ? " (unsure)" : ""}
          </dd>
        </div>
        <div>
          <dt>Chords</dt>
          <dd>{a.chords.map(chordName).join(" – ")}</dd>
        </div>
        <div>
          <dt>Delivery</dt>
          <dd>
            {deliveryName(a)} · {range}
          </dd>
        </div>
        <div>
          <dt>Flow</dt>
          <dd>
            {flowName(a)} · {a.onsetsPerBeat.toFixed(1)} syllables/beat
            {a.syncopation > 0.45 ? " · syncopated" : ""}
          </dd>
        </div>
        <div>
          <dt>Lines</dt>
          <dd>
            {a.phrases.length} lines · {a.phraseBars}-bar phrases · {a.stanzas}{" "}
            {a.stanzas === 1 ? "verse" : "verses"}
          </dd>
        </div>
      </dl>
      <div className="beatgen__accents" aria-label="Where the vocal lands in the bar">
        {a.accents.map((value, i) => (
          <span
            key={i}
            className={`beatgen__accent${i % 4 === 0 ? " beatgen__accent--beat" : ""}`}
            style={{ height: `${Math.max(6, value * 100)}%` }}
            title={`Step ${i + 1}: ${Math.round(value * 100)}%`}
          />
        ))}
      </div>
      <p className="beatgen__accents-label">Vocal accents across one bar (16 steps)</p>
    </div>
  );
}

/** The first bar of each row, as dots. */
function MiniGrid({ pattern }: { pattern: Pattern }) {
  return (
    <div className="beatgen__grid" aria-hidden>
      {pattern.rows.map((row) => (
        <div key={row.id} className="beatgen__grid-row">
          <span className="beatgen__grid-label">{soundLabel(row.sound)}</span>
          {Array.from({ length: STEPS_PER_BAR }, (_, i) => (
            <span
              key={i}
              className={`beatgen__cell${row.steps[i] ? " beatgen__cell--on" : ""}${
                i % 4 === 0 ? " beatgen__cell--beat" : ""
              }`}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
