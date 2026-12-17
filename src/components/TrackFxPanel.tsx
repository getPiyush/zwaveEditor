import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SyntheticEvent } from "react";
import { createPortal } from "react-dom";

import { beatSeconds } from "../lib/beat";
import {
  compIsActive,
  DEFAULT_FX,
  driveIsActive,
  eqIsActive,
  fullFx,
  fxIsActive,
  MAX_DELAY_SECONDS,
  MAX_DUCK_RELEASE,
  MIN_DUCK_RELEASE,
} from "../lib/fx";
import {
  COMP_PRESETS,
  compOutput,
  DRIVE_MODES,
  DRIVE_PRESETS,
  EQ_PRESETS,
  eqResponse,
  formatDb,
  formatHz,
  fromMidHz,
  MAX_EQ_DB,
  sameSettings,
  toMidHz,
  type Preset,
} from "../lib/tone";
import type { CompSettings, DriveSettings, EqSettings, TrackFx } from "../types";

interface Props {
  name: string;
  fx: TrackFx | undefined;
  /** Beat mode's tempo, for delay times that land on the grid. */
  bpm?: number;
  /** The button it opened from; the panel sits beside it. */
  anchor: HTMLElement;
  onChange: (fx: TrackFx | undefined) => void;
  onClose: () => void;
}

const PANEL_WIDTH = 300;

type Tab = "eq" | "drive" | "comp" | "space" | "duck";

const TABS: { id: Tab; label: string; title: string }[] = [
  { id: "eq", label: "EQ", title: "Boost or cut the lows, mids and highs" },
  { id: "drive", label: "Drive", title: "Distortion: saturation, clipping, folding and bitcrushing" },
  { id: "comp", label: "Comp", title: "A compressor: evens out the level and adds punch" },
  { id: "space", label: "Space", title: "Reverb and delay" },
  { id: "duck", label: "Duck", title: "Sidechain-style pumping on every beat" },
];

/** Whether a tab's effect is doing anything, for the dot on its button. */
function tabIsActive(tab: Tab, fx: TrackFx): boolean {
  switch (tab) {
    case "eq":
      return eqIsActive(fx.eq);
    case "drive":
      return driveIsActive(fx.drive);
    case "comp":
      return compIsActive(fx.comp);
    case "space":
      return fx.wet > 0 && (fx.reverb > 0 || fx.delay > 0);
    case "duck":
      return (fx.duck ?? 0) > 0;
  }
}

const CURVE_W = 268;
const CURVE_H = 64;

/** The EQ's response from 20 Hz to 20 kHz, ±MAX_EQ_DB. */
function EqCurve({ eq }: { eq: EqSettings }) {
  const points = Array.from({ length: 90 }, (_, i) => {
    const hz = 20 * Math.pow(1000, i / 89);
    const db = Math.max(-MAX_EQ_DB, Math.min(MAX_EQ_DB, eqResponse(eq, hz)));
    return `${((i / 89) * CURVE_W).toFixed(1)},${(CURVE_H / 2 - (db / MAX_EQ_DB) * (CURVE_H / 2 - 3)).toFixed(1)}`;
  });
  const grid = [100, 1000, 10000].map((hz) => (Math.log10(hz / 20) / 3) * CURVE_W);
  return (
    <svg className="fx__curve" width={CURVE_W} height={CURVE_H} viewBox={`0 0 ${CURVE_W} ${CURVE_H}`} aria-hidden>
      {grid.map((x) => (
        <line key={x} x1={x} x2={x} y1={0} y2={CURVE_H} className="fx__curve-grid" />
      ))}
      <line x1={0} x2={CURVE_W} y1={CURVE_H / 2} y2={CURVE_H / 2} className="fx__curve-grid" />
      <polyline points={points.join(" ")} className="fx__curve-line" />
    </svg>
  );
}

/** The compressor's curve: level in across, level out up, from -60 dB to 0. */
function CompCurve({ comp }: { comp: CompSettings }) {
  const size = CURVE_H;
  const toXY = (db: number) => ((db + 60) / 60) * size;
  const points = Array.from({ length: 61 }, (_, i) => {
    const input = i - 60;
    const out = Math.max(-60, Math.min(0, compOutput(comp, input)));
    return `${toXY(input).toFixed(1)},${(size - toXY(out)).toFixed(1)}`;
  });
  const t = toXY(comp.threshold);
  return (
    <svg className="fx__curve fx__curve--square" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <line x1={0} y1={size} x2={size} y2={0} className="fx__curve-grid" />
      <line x1={t} x2={t} y1={0} y2={size} className="fx__curve-grid fx__curve-grid--threshold" />
      <polyline points={points.join(" ")} className="fx__curve-line" />
    </svg>
  );
}

/** Delay times as fractions of a beat, offered in beat mode. */
const SYNCED_DELAYS: { label: string; beats: number }[] = [
  { label: "1/16", beats: 0.25 },
  { label: "1/8", beats: 0.5 },
  { label: "1/8.", beats: 0.75 },
  { label: "1/4", beats: 1 },
  { label: "1/2", beats: 2 },
];

/** Ducking starting points: how deep each beat dips and how fast it comes back. */
const DUCK_PRESETS: { label: string; duck: number; duckRelease: number; title: string }[] = [
  { label: "Subtle", duck: 0.35, duckRelease: 0.4, title: "A gentle breath on every beat, for pads and chords" },
  { label: "Pump", duck: 0.7, duckRelease: 0.6, title: "The classic house and EDM pump, for bass and synths" },
  { label: "Hard", duck: 0.95, duckRelease: 0.8, title: "Near silence on the beat, swelling back: big-room and future bass" },
];

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/**
 * A track's reverb, delay, wet and dry, in a panel floating beside its FX
 * button. It is portalled out of the track header, which clips its contents.
 */
export function TrackFxPanel({ name, fx, bpm, anchor, onChange, onClose }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const settings = fullFx(fx);
  // Opens on the first effect in use, or the EQ.
  const [tab, setTab] = useState<Tab>(() => TABS.find(({ id }) => tabIsActive(id, settings))?.id ?? "eq");

  useLayoutEffect(() => {
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const height = panel.current?.offsetHeight ?? 0;
      const left = Math.min(rect.right + 8, window.innerWidth - PANEL_WIDTH - 8);
      const top = Math.max(8, Math.min(rect.top - 8, window.innerHeight - height - 8));
      setPosition({ top, left: Math.max(8, left) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor]);

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [anchor, onClose]);

  // Kept even while it changes nothing (say, Wet set before Reverb), so no
  // setting is lost; the engine skips effects that leave the sound as it is.
  const set = (changes: Partial<TrackFx>) => onChange({ ...settings, ...changes });
  const setEq = (changes: Partial<EqSettings>) => set({ eq: { ...settings.eq, ...changes } });
  const setDrive = (changes: Partial<DriveSettings>) => set({ drive: { ...settings.drive, ...changes } });
  const setComp = (changes: Partial<CompSettings>) => set({ comp: { ...settings.comp, ...changes } });

  /** A row of preset buttons; the one matching the current settings is lit. */
  const presetRow = <T extends object>(label: string, presets: Preset<T>[], current: T, apply: (settings: T) => void) => (
    <div className="fx__sync" role="group" aria-label={label}>
      {presets.map((preset) => {
        const on = sameSettings(current, preset.settings);
        return (
          <button
            key={preset.label}
            type="button"
            className={`btn btn--small${on ? " fx__sync--on" : ""}`}
            onClick={() => apply(preset.settings)}
            title={preset.title}
            aria-pressed={on}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
  );
  const slider = (
    label: string,
    value: number,
    shown: string,
    min: number,
    max: number,
    step: number,
    apply: (value: number) => void,
    title: string,
  ) => (
    <label className="fx__row" title={title}>
      <span className="fx__label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => apply(Number(event.target.value))}
        aria-label={`${label} for ${name}`}
      />
      <span className="fx__value">{shown}</span>
    </label>
  );

  // A portal still bubbles React events up the component tree, into the
  // track row and the timeline, which would seek, select or grab the pointer.
  // Keys stop here too, so Space on a button doesn't start playback.
  const contain = (event: SyntheticEvent) => event.stopPropagation();

  return createPortal(
    <div
      ref={panel}
      className="fx"
      style={{ top: position.top, left: position.left, width: PANEL_WIDTH }}
      role="dialog"
      aria-label={`Effects for ${name}`}
      onPointerDown={contain}
      onPointerUp={contain}
      onMouseDown={contain}
      onMouseUp={contain}
      onClick={contain}
      onDoubleClick={contain}
      onContextMenu={contain}
      onWheel={contain}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onClose();
      }}
    >
      <div className="fx__head">
        <span className="fx__title">Effects · {name}</span>
        <button
          type="button"
          className="btn btn--small"
          // Automation lanes are drawn on the timeline, not here, so they stay.
          onClick={() => onChange(settings.lanes?.length ? { ...DEFAULT_FX, lanes: settings.lanes } : undefined)}
          disabled={!fxIsActive({ ...settings, lanes: undefined })}
          title="Turn every effect off (automation lanes stay)"
        >
          Reset
        </button>
      </div>

      <div className="fx__tabs" role="tablist" aria-label="Effect">
        {TABS.map(({ id, label, title }) => (
          <button
            key={id}
            type="button"
            role="tab"
            className={`fx__tab${tab === id ? " fx__tab--on" : ""}`}
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            title={title}
          >
            {label}
            {tabIsActive(id, settings) && <span className="fx__dot" aria-label="(on)" />}
          </button>
        ))}
      </div>

      {tab === "eq" && (
        <>
          <EqCurve eq={settings.eq} />
          {slider("Low", settings.eq.low, formatDb(settings.eq.low), -MAX_EQ_DB, MAX_EQ_DB, 0.5, (low) => setEq({ low }), "Boost or cut below about 120 Hz: the weight of kicks and basses")}
          {slider("Mid", settings.eq.mid, formatDb(settings.eq.mid), -MAX_EQ_DB, MAX_EQ_DB, 0.5, (mid) => setEq({ mid }), "Boost or cut around the frequency below")}
          {slider("Mid freq", fromMidHz(settings.eq.midHz), formatHz(settings.eq.midHz), 0, 1, 0.005, (x) => setEq({ midHz: toMidHz(x) }), "Where the Mid band sits: 200–400 Hz is mud, 1–3 kHz is presence")}
          {slider("High", settings.eq.high, formatDb(settings.eq.high), -MAX_EQ_DB, MAX_EQ_DB, 0.5, (high) => setEq({ high }), "Boost or cut above about 8 kHz: air and sizzle")}
          {presetRow("EQ presets", EQ_PRESETS, settings.eq, (eq) => set({ eq }))}
          {eqIsActive(settings.eq) && (
            <button type="button" className="btn btn--small fx__off" onClick={() => set({ eq: DEFAULT_FX.eq })}>
              Flatten
            </button>
          )}
        </>
      )}

      {tab === "drive" && (
        <>
          <div className="fx__sync" role="radiogroup" aria-label="Distortion type">
            {DRIVE_MODES.map(({ value, label, title }) => (
              <button
                key={value}
                type="button"
                className={`btn btn--small${settings.drive.mode === value ? " fx__sync--on" : ""}`}
                onClick={() => setDrive({ mode: value })}
                title={title}
                aria-pressed={settings.drive.mode === value}
              >
                {label}
              </button>
            ))}
          </div>
          {slider("Drive", settings.drive.amount, settings.drive.amount > 0 ? percent(settings.drive.amount) : "off", 0, 1, 0.01, (amount) => setDrive({ amount }), "How hard the sound is pushed. Off at 0. The level is trimmed as it goes up, so it adds grit, not volume.")}
          {slider("Mix", settings.drive.mix, percent(settings.drive.mix), 0, 1, 0.01, (mix) => setDrive({ mix }), "How much of the distorted sound is heard; the rest is clean. Below 100% keeps the punch of the original.")}
          {presetRow("Distortion presets", DRIVE_PRESETS, settings.drive, (drive) => set({ drive }))}
        </>
      )}

      {tab === "comp" && (
        <>
          <div className="fx__comp">
            <CompCurve comp={settings.comp} />
            <p className="fx__hint">
              {compIsActive(settings.comp)
                ? `Above ${settings.comp.threshold} dB, every ${settings.comp.ratio.toFixed(1)} dB louder comes out 1 dB louder.`
                : "Off. Raise the ratio above 1:1 to turn it on."}
            </p>
          </div>
          {slider("Threshold", settings.comp.threshold, `${settings.comp.threshold.toFixed(0)} dB`, -60, 0, 0.5, (threshold) => setComp({ threshold }), "The level where it starts turning down. Lower catches more of the sound.")}
          {slider("Ratio", settings.comp.ratio, settings.comp.ratio > 1 ? `${settings.comp.ratio.toFixed(1)}:1` : "off", 1, 20, 0.1, (ratio) => setComp({ ratio }), "How hard it turns down past the threshold. 1:1 is off; 2–4 is natural; 10+ squashes.")}
          {slider("Attack", settings.comp.attack, `${settings.comp.attack < 10 ? settings.comp.attack.toFixed(1) : Math.round(settings.comp.attack)} ms`, 0.1, 100, 0.1, (attack) => setComp({ attack }), "How fast it clamps down. Slower lets the start of each hit through for more punch.")}
          {slider("Release", settings.comp.release, `${Math.round(settings.comp.release)} ms`, 10, 1000, 1, (release) => setComp({ release }), "How fast it lets go after the sound drops.")}
          {slider("Makeup", settings.comp.makeup, formatDb(settings.comp.makeup), 0, 24, 0.5, (makeup) => setComp({ makeup }), "Gain afterwards, to win back the level it took away.")}
          {presetRow("Compressor presets", COMP_PRESETS, settings.comp, (comp) => set({ comp }))}
        </>
      )}

      {tab === "space" && (
        <>
          {slider(
            "Reverb",
            settings.reverb,
            settings.reverb > 0 ? percent(settings.reverb) : "off",
            0,
            1,
            0.01,
            (reverb) => set({ reverb }),
            "Room size: small rooms are tight, large ones ring on. Off at 0.",
          )}
          {slider(
            "Delay",
            settings.delay,
            settings.delay > 0 ? `${Math.round(settings.delay * 1000)} ms` : "off",
            0,
            MAX_DELAY_SECONDS,
            0.005,
            (delay) => set({ delay }),
            "Time between echoes. Off at 0.",
          )}
          {bpm !== undefined && (
            <div className="fx__sync" role="group" aria-label="Delay time in beats">
              {SYNCED_DELAYS.map(({ label, beats }) => {
                const seconds = beatSeconds(bpm) * beats;
                const on = Math.abs(settings.delay - seconds) < 0.002;
                return (
                  <button
                    key={label}
                    type="button"
                    className={`btn btn--small${on ? " fx__sync--on" : ""}`}
                    disabled={seconds > MAX_DELAY_SECONDS}
                    onClick={() => set({ delay: Number(seconds.toFixed(4)) })}
                    title={`${label} note at ${bpm} BPM: ${Math.round(seconds * 1000)} ms`}
                    aria-pressed={on}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          {slider(
            "Feedback",
            settings.feedback,
            percent(settings.feedback),
            0,
            0.9,
            0.01,
            (feedback) => set({ feedback }),
            "How many echoes: each one comes round this much quieter.",
          )}
          {slider(
            "Wet",
            settings.wet,
            percent(settings.wet),
            0,
            1.5,
            0.01,
            (wet) => set({ wet }),
            "Level of the reverb and echoes.",
          )}
          {slider(
            "Dry",
            settings.dry,
            percent(settings.dry),
            0,
            1.5,
            0.01,
            (dry) => set({ dry }),
            "Level of the track itself. Take it to 0 to hear only the effects.",
          )}
          {settings.wet === 0 && (settings.reverb > 0 || settings.delay > 0) && (
            <p className="fx__hint">Turn up Wet to hear the reverb and delay.</p>
          )}
        </>
      )}

      {tab === "duck" && (
        <>
          <p className="fx__hint fx__hint--lead">
            The track dips on every beat and swells back up, as if the kick pushed it down.
          </p>
          {slider(
            "Depth",
            settings.duck ?? 0,
            (settings.duck ?? 0) > 0 ? percent(settings.duck) : "off",
            0,
            1,
            0.01,
            (duck) => set({ duck }),
            "How far the track dips on every beat. Off at 0.",
          )}
          {slider(
            "Release",
            settings.duckRelease ?? 0.5,
            `${(settings.duckRelease ?? 0.5).toFixed(2)} beat`,
            MIN_DUCK_RELEASE,
            MAX_DUCK_RELEASE,
            0.01,
            (duckRelease) => set({ duckRelease }),
            "How long it takes to come back up, in beats: short is choppy, long is a slow swell.",
          )}
          <div className="fx__sync" role="group" aria-label="Ducking presets">
            {DUCK_PRESETS.map(({ label, duck, duckRelease, title }) => {
              const on = Math.abs((settings.duck ?? 0) - duck) < 0.005 && Math.abs((settings.duckRelease ?? 0.5) - duckRelease) < 0.005;
              return (
                <button
                  key={label}
                  type="button"
                  className={`btn btn--small${on ? " fx__sync--on" : ""}`}
                  onClick={() => set({ duck, duckRelease })}
                  title={title}
                  aria-pressed={on}
                >
                  {label}
                </button>
              );
            })}
          </div>
          {bpm === undefined && (settings.duck ?? 0) > 0 && (
            <p className="fx__hint">Ducking follows the tempo set in Beat mode.</p>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}
