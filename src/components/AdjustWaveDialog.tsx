import { useState } from "react";
import {
  adjustVolume,
  fadeIn,
  fadeOut,
  adjustPitch,
  adjustTime,
  reverseRange,
  invertRange,
  shiftPitch,
  stretchRange,
  enhanceVoice,
  VOICE_PRESET,
  type VoiceChain,
} from "../lib/api";
import { isCancelled, runJob } from "../state/jobs";
import type { Selection } from "../types";
import { fitFactor, guessBeats, impliedBpm, LOOP_LENGTHS } from "../lib/chop";

import type { ClipInfo } from "../types";

interface Props {
  selection: Selection;
  /** The session tempo, for fitting the selection to it. */
  bpm: number;
  /** A clip came back edited; `label` names the edit for undo. */
  onClipUpdated: (clipInfo: ClipInfo, label: string) => void;
  onClose: () => void;
}

/** How far the stretch allows, matching the Rust side. */
const MIN_STRETCH = 0.25;
const MAX_STRETCH = 4;

export function AdjustWaveDialog({ selection, bpm, onClipUpdated, onClose }: Props) {
  const [volume, setVolume] = useState(1);
  // In semitones.
  const [pitch, setPitch] = useState(0);
  const [keepLength, setKeepLength] = useState(true);
  const [time, setTime] = useState(1);
  const [keepPitch, setKeepPitch] = useState(true);
  const seconds = selection.end - selection.start;
  const [beats, setBeats] = useState(() => guessBeats(seconds, bpm));
  const fit = fitFactor(seconds, beats, bpm);
  const canFit = fit >= MIN_STRETCH && fit <= MAX_STRETCH && Math.abs(fit - 1) > 1e-4;
  const [denoise, setDenoise] = useState(0.6);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAdjustVolume = async () => {
    try {
      setError(null);
      setProcessing(true);
      const updated = await adjustVolume(selection.clipId, selection.start, selection.end, volume);
      setVolume(1);
      setProcessing(false);
      onClipUpdated(updated, "Adjust volume");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  const handleFadeIn = async () => {
    try {
      setError(null);
      setProcessing(true);
      const updated = await fadeIn(selection.clipId, selection.start, selection.end);
      setProcessing(false);
      onClipUpdated(updated, "Fade in");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  const handleFadeOut = async () => {
    try {
      setError(null);
      setProcessing(true);
      const updated = await fadeOut(selection.clipId, selection.start, selection.end);
      setProcessing(false);
      onClipUpdated(updated, "Fade out");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  const handleAdjustPitch = async () => {
    try {
      setError(null);
      setProcessing(true);
      const updated = keepLength
        ? await runJob("Shifting pitch", (job) =>
            shiftPitch(selection.clipId, selection.start, selection.end, pitch, job),
          )
        : await adjustPitch(selection.clipId, selection.start, selection.end, 2 ** (pitch / 12));
      setPitch(0);
      setProcessing(false);
      onClipUpdated(updated, keepLength ? "Shift pitch" : "Change pitch");
    } catch (err) {
      if (!isCancelled(err)) setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  /** Stretches the selection by `factor`, keeping its pitch. */
  const stretch = async (factor: number, label: string) => {
    try {
      setError(null);
      setProcessing(true);
      const updated = await runJob("Stretching", (job) =>
        stretchRange(selection.clipId, selection.start, selection.end, factor, job),
      );
      setTime(1);
      setProcessing(false);
      onClipUpdated(updated, label);
    } catch (err) {
      if (!isCancelled(err)) setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  const handleAdjustTime = async () => {
    if (keepPitch) {
      await stretch(time, "Stretch");
      return;
    }
    try {
      setError(null);
      setProcessing(true);
      const updated = await adjustTime(selection.clipId, selection.start, selection.end, time);
      setTime(1);
      setProcessing(false);
      onClipUpdated(updated, "Change speed");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  const handleVoice = async (chain: VoiceChain) => {
    try {
      setError(null);
      setProcessing(true);
      const updated = await runJob("Enhancing voice", (job) =>
        enhanceVoice(selection.clipId, selection.start, selection.end, chain, job),
      );
      setProcessing(false);
      onClipUpdated(updated, "Enhance voice");
    } catch (err) {
      if (!isCancelled(err)) setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  const handleReverse = async () => {
    try {
      setError(null);
      setProcessing(true);
      const updated = await reverseRange(selection.clipId, selection.start, selection.end);
      setProcessing(false);
      onClipUpdated(updated, "Reverse");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  const handleInvert = async () => {
    try {
      setError(null);
      setProcessing(true);
      const updated = await invertRange(selection.clipId, selection.start, selection.end);
      setProcessing(false);
      onClipUpdated(updated, "Invert");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProcessing(false);
    }
  };

  return (
    <div className="modal__backdrop" onClick={onClose}>
      <div className="modal__content" onClick={(e) => e.stopPropagation()}>
        <div className="modal__header">
          <h2>Adjust Wave</h2>
          <button className="modal__close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="modal__body">
          {error && <p className="modal__error">{error}</p>}

          <div className="adjust-form">
            <div className="adjust-section">
              <label>
                Volume: {(volume * 100).toFixed(0)}%
                <input
                  type="range"
                  min="0"
                  max="2"
                  step="0.1"
                  value={volume}
                  onChange={(e) => setVolume(parseFloat(e.target.value))}
                  disabled={processing}
                />
              </label>
              <button
                onClick={handleAdjustVolume}
                disabled={processing || volume === 1}
                className="btn btn--small"
              >
                Apply Volume
              </button>
            </div>

            <div className="adjust-section">
              <label>
                Pitch: {pitch > 0 ? "+" : pitch < 0 ? "−" : ""}
                {Math.abs(pitch)} {Math.abs(pitch) === 1 ? "semitone" : "semitones"}
                <input
                  type="range"
                  min="-12"
                  max="12"
                  step="1"
                  value={pitch}
                  onChange={(e) => setPitch(parseFloat(e.target.value))}
                  onDoubleClick={() => setPitch(0)}
                  disabled={processing}
                />
              </label>
              <label className="adjust-check" title="Change the pitch without speeding up or slowing down">
                <input type="checkbox" checked={keepLength} onChange={(e) => setKeepLength(e.target.checked)} />
                Keep length
              </label>
              <button
                onClick={handleAdjustPitch}
                disabled={processing || pitch === 0}
                className="btn btn--small"
              >
                Apply Pitch
              </button>
            </div>

            <div className="adjust-section">
              <label>
                Time: {(time * 100).toFixed(0)}%
                <input
                  type="range"
                  min="0.5"
                  max="2"
                  step="0.1"
                  value={time}
                  onChange={(e) => setTime(parseFloat(e.target.value))}
                  disabled={processing}
                />
              </label>
              <label className="adjust-check" title="Change the length without changing the pitch (off: like a record sped up or slowed down)">
                <input type="checkbox" checked={keepPitch} onChange={(e) => setKeepPitch(e.target.checked)} />
                Keep pitch
              </label>
              <button
                onClick={handleAdjustTime}
                disabled={processing || time === 1}
                className="btn btn--small"
              >
                Apply Time
              </button>
            </div>

            <div className="adjust-section adjust-section--fit">
              <label>
                The selection is
                <select value={beats} onChange={(e) => setBeats(Number(e.target.value))} disabled={processing}>
                  {LOOP_LENGTHS.map((length) => (
                    <option key={length.beats} value={length.beats}>
                      {length.label}
                    </option>
                  ))}
                </select>
                <span className="adjust-hint">
                  so it plays at {impliedBpm(seconds, beats).toFixed(1)} BPM
                </span>
              </label>
              <button
                onClick={() => void stretch(fit, `Fit to ${bpm} BPM`)}
                disabled={processing || !canFit}
                className="btn btn--small"
                title={
                  canFit
                    ? `Stretch it to ${(fit * 100).toFixed(1)}% of its length, keeping the pitch, so it fits ${bpm} BPM`
                    : Math.abs(fit - 1) <= 1e-4
                      ? "It already fits the session tempo"
                      : "That would stretch it more than four times"
                }
              >
                Fit to {bpm} BPM
              </button>
            </div>

            <div className="adjust-section adjust-section--fades">
              <button
                onClick={handleFadeIn}
                disabled={processing}
                className="btn btn--secondary btn--small"
              >
                Fade In
              </button>
              <button
                onClick={handleFadeOut}
                disabled={processing}
                className="btn btn--secondary btn--small"
              >
                Fade Out
              </button>
            </div>

            <div className="adjust-section adjust-section--voice">
              <h3>Voice</h3>
              <button
                onClick={() => handleVoice(VOICE_PRESET)}
                disabled={processing}
                className="btn btn--small"
                title="Remove rumble and noise, tame harsh s sounds, add clarity and even out the level"
              >
                {processing ? "Processing…" : "Enhance voice"}
              </button>
              <label>
                Noise reduction: {(denoise * 100).toFixed(0)}%
                <input
                  type="range"
                  min="0.1"
                  max="1"
                  step="0.1"
                  value={denoise}
                  onChange={(e) => setDenoise(parseFloat(e.target.value))}
                  disabled={processing}
                />
              </label>
              <div className="adjust-voice-tools">
                <button
                  onClick={() => handleVoice({ denoise })}
                  disabled={processing}
                  className="btn btn--secondary btn--small"
                  title="Learns the background noise from the quiet gaps in the selection and removes it"
                >
                  Reduce noise
                </button>
                <button
                  onClick={() => handleVoice({ highPassHz: 80 })}
                  disabled={processing}
                  className="btn btn--secondary btn--small"
                  title="Cut low rumble, hum, and mic thumps below 80 Hz"
                >
                  Remove rumble
                </button>
                <button
                  onClick={() => handleVoice({ deEss: 0.6 })}
                  disabled={processing}
                  className="btn btn--secondary btn--small"
                  title="Soften harsh s and sh sounds"
                >
                  De-ess
                </button>
                <button
                  onClick={() => handleVoice({ clarityDb: 3 })}
                  disabled={processing}
                  className="btn btn--secondary btn--small"
                  title="Boost presence and air so speech cuts through"
                >
                  Clarity
                </button>
                <button
                  onClick={() => handleVoice({ level: true })}
                  disabled={processing}
                  className="btn btn--secondary btn--small"
                  title="Even out loud and quiet words, then bring the level up to -1 dB"
                >
                  Level
                </button>
              </div>
            </div>

            <div className="adjust-buttons">
              <button
                onClick={handleReverse}
                disabled={processing}
                className="btn btn--secondary btn--small"
                title="Play audio backwards"
              >
                Reverse
              </button>
              <button
                onClick={handleInvert}
                disabled={processing}
                className="btn btn--secondary btn--small"
                title="Flip waveform vertically"
              >
                Invert
              </button>
              <button onClick={onClose} disabled={processing} className="btn btn--primary">
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
