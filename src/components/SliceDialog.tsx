import { useEffect, useMemo, useState } from "react";

import { detectOnsets, getPeaks, saveRangeAsSample } from "../lib/api";
import {
  chopPattern,
  cleanSlices,
  gridSlices,
  guessBeats,
  impliedBpm,
  LOOP_LENGTHS,
  MAX_SLICES,
  SLICE_MODES,
  type SliceMode,
} from "../lib/chop";
import type { ClipInfo, Pattern, Selection } from "../types";

interface Props {
  selection: Selection;
  clip: ClipInfo;
  /** The session tempo the chop pattern plays at. */
  bpm: number;
  /** Opens the finished pattern in the pattern editor. */
  onChop: (pattern: Pattern) => void;
  onClose: () => void;
}

const WAVE_WIDTH = 560;
const WAVE_HEIGHT = 96;

/**
 * Cuts the selection into slices (at its hits, or evenly) and makes a pattern
 * that plays them back on the grid: the loop at the session's tempo, ready to
 * rearrange.
 */
export function SliceDialog({ selection, clip, bpm, onChop, onClose }: Props) {
  const seconds = selection.end - selection.start;
  const [beats, setBeats] = useState(() => guessBeats(seconds, bpm));
  const [mode, setMode] = useState<SliceMode>("hits");
  const [sensitivity, setSensitivity] = useState(0.5);
  const [onsets, setOnsets] = useState<number[] | null>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const rate = clip.sampleRate;
    getPeaks(clip.id, selection.start * rate, selection.end * rate, WAVE_WIDTH)
      .then((data) => setPeaks(data.channels[0] ?? null))
      .catch(() => setPeaks(null));
  }, [clip.id, clip.sampleRate, selection.start, selection.end]);

  // Hits are found again as the sensitivity settles.
  useEffect(() => {
    if (mode !== "hits") return;
    let live = true;
    const timer = window.setTimeout(() => {
      detectOnsets(clip.id, selection.start, selection.end, sensitivity)
        .then((found) => live && setOnsets(found))
        .catch((err) => live && setError(err instanceof Error ? err.message : String(err)));
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [mode, sensitivity, clip.id, selection.start, selection.end]);

  const slices = useMemo(() => {
    if (mode === "hits") return onsets ? cleanSlices(onsets, seconds) : [0];
    const perBeat = SLICE_MODES.find((m) => m.id === mode)?.perBeat ?? 4;
    return gridSlices(seconds, beats, perBeat);
  }, [mode, onsets, seconds, beats]);

  const chop = async () => {
    setBusy(true);
    setError(null);
    try {
      const stem = clip.name.replace(/\.[^.]+$/, "");
      const sample = await saveRangeAsSample(clip.id, selection.start, selection.end, `${stem} chop`);
      onChop(chopPattern({ ...sample, seconds, beats, slices }, bpm));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="modal__backdrop" onClick={onClose}>
      <div className="modal__content slice" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Slice">
        <div className="modal__header">
          <h2>Slice into a chop pattern</h2>
          <button className="modal__close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal__body slice__body">
          {error && <p className="modal__error">{error}</p>}

          <svg
            className="slice__wave"
            viewBox={`0 0 ${WAVE_WIDTH} ${WAVE_HEIGHT}`}
            width={WAVE_WIDTH}
            height={WAVE_HEIGHT}
            role="img"
            aria-label={`${slices.length} slices`}
          >
            {peaks && <path d={wavePath(peaks)} className="slice__peaks" />}
            {slices.map((start, i) => {
              const x = (start / seconds) * WAVE_WIDTH;
              return (
                <g key={i}>
                  <line x1={x} x2={x} y1={0} y2={WAVE_HEIGHT} className="slice__cut" />
                  {slices.length <= 32 && (
                    <text x={x + 2} y={10} className="slice__label">
                      {i + 1}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          <div className="slice__controls">
            <label>
              The selection is
              <select value={beats} onChange={(e) => setBeats(Number(e.target.value))}>
                {LOOP_LENGTHS.map((length) => (
                  <option key={length.beats} value={length.beats}>
                    {length.label}
                  </option>
                ))}
              </select>
              <span className="adjust-hint">({impliedBpm(seconds, beats).toFixed(1)} BPM)</span>
            </label>
            <label>
              Cut
              <select value={mode} onChange={(e) => setMode(e.target.value as SliceMode)}>
                {SLICE_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            {mode === "hits" && (
              <label title="How small a hit still counts">
                Sensitivity
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={sensitivity}
                  onChange={(e) => setSensitivity(Number(e.target.value))}
                  aria-label="Sensitivity"
                />
              </label>
            )}
          </div>

          <p className="slice__summary">
            {slices.length} {slices.length === 1 ? "slice" : "slices"}
            {slices.length >= MAX_SLICES ? ` (the most a chop can have)` : ""}. The pattern plays them on the
            nearest sixteenth at {bpm} BPM, so the loop fits the session&apos;s tempo; change which slice each step
            plays to make a new groove from its pieces.
          </p>

          <div className="adjust-buttons">
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" onClick={() => void chop()} disabled={busy}>
              {busy ? "Saving…" : "Make chop pattern"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The waveform as a filled outline, from flat [min, max, rms] triples. */
function wavePath(peaks: number[]): string {
  const columns = Math.floor(peaks.length / 3);
  if (columns === 0) return "";
  const mid = WAVE_HEIGHT / 2;
  const scale = WAVE_HEIGHT / 2 - 2;
  const step = WAVE_WIDTH / columns;
  let top = "";
  let bottom = "";
  for (let i = 0; i < columns; i++) {
    const x = (i * step).toFixed(1);
    top += `${i === 0 ? "M" : "L"}${x} ${(mid - peaks[i * 3 + 1] * scale).toFixed(1)}`;
    bottom = `L${x} ${(mid - peaks[i * 3] * scale).toFixed(1)}` + bottom;
  }
  return `${top}${bottom}Z`;
}
