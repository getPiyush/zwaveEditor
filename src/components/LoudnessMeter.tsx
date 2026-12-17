import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  curvePath,
  formatClock,
  formatDb,
  gainToDb,
  LOUDNESS_TARGETS,
  METER_CEILING,
  METER_FLOOR,
  meterFraction,
  ON_TARGET_LU,
  targetById,
  verdicts,
  type LoudnessTarget,
  type Verdict,
} from "../lib/loudness";
import { measureSong, resetMeter, setLoudnessTarget, useMeter, watchMeter } from "../state/meter";
import type { BeatSettings, LoudnessReport } from "../types";

interface Props {
  settings: BeatSettings;
  /** Whether there is anything to measure. */
  canMeasure: boolean;
  onChange: (changes: Partial<BeatSettings>) => void;
}

const PANEL_WIDTH = 340;

/**
 * The beat bar's loudness meter: short-term loudness against the target,
 * with a light for clipping. Clicking it opens the full loudness panel.
 */
export function LoudnessMeter({ settings, canMeasure, onChange }: Props) {
  const reading = useMeter((s) => s.reading);
  const target = targetById(useMeter((s) => s.targetId));
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(watchMeter, []);

  const shortTerm = reading?.shortTerm ?? null;
  const over = (reading?.clips ?? 0) > 0 || (reading?.truePeak ?? -Infinity) > 0;
  const near = shortTerm !== null && Math.abs(shortTerm - target.lufs) <= ON_TARGET_LU;

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`lmeter${open ? " lmeter--open" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title={`Loudness (short-term) against ${formatDb(target.lufs)} LUFS for ${target.label}. Click for the full meter.`}
        aria-label="Loudness meter"
        aria-expanded={open}
      >
        <span className="beatbar__label">LUFS</span>
        <span className="lmeter__track" aria-hidden="true">
          <span
            className={`lmeter__fill${near ? " lmeter__fill--near" : ""}`}
            style={{ width: `${meterFraction(shortTerm) * 100}%` }}
          />
          <span className="lmeter__level" style={{ left: `${meterFraction(reading?.level) * 100}%` }} />
          <span className="lmeter__target" style={{ left: `${meterFraction(target.lufs) * 100}%` }} />
        </span>
        <span className="lmeter__value">{formatDb(shortTerm)}</span>
        <span
          className={`lmeter__clip${over ? " lmeter__clip--on" : ""}`}
          title={over ? "Clipping or over 0 dBTP since the meter last started over" : "No clipping"}
        />
      </button>
      {open && button.current && (
        <LoudnessPanel
          anchor={button.current}
          settings={settings}
          canMeasure={canMeasure}
          onChange={onChange}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

interface PanelProps extends Props {
  anchor: HTMLElement;
  onClose: () => void;
}

function LoudnessPanel({ anchor, settings, canMeasure, onChange, onClose }: PanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const { reading, targetId, report, measuredWith, measuring, error } = useMeter();
  const target = targetById(targetId);

  useLayoutEffect(() => {
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const left = Math.min(rect.right - PANEL_WIDTH, window.innerWidth - PANEL_WIDTH - 8);
      setPosition({ top: rect.bottom + 6, left: Math.max(8, left) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);

  // Stays open while playing and editing; only Escape or × closes it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const live = reading && reading.seconds >= 3 ? verdicts(reading, target) : [];

  return (
    <div
      ref={panel}
      className="fx lpanel"
      style={{ top: position.top, left: position.left, width: PANEL_WIDTH }}
      role="dialog"
      aria-label="Loudness"
    >
      <div className="lpanel__head">
        <strong>Loudness</strong>
        <select
          value={target.id}
          onChange={(event) => setLoudnessTarget(event.target.value)}
          aria-label="Loudness target"
          title="What the mix is aimed at"
        >
          {LOUDNESS_TARGETS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label} · {formatDb(t.lufs)}
            </option>
          ))}
        </select>
        <button type="button" className="transport__close" onClick={onClose} aria-label="Close the loudness meter">
          ×
        </button>
      </div>

      <section className="lpanel__section">
        <div className="lpanel__title">
          <span>Playing now</span>
          <button type="button" className="lpanel__small" onClick={resetMeter} title="Start the integrated reading, range and peaks over">
            Reset
          </button>
        </div>
        <Bar label="Momentary" value={reading?.momentary} target={target} />
        <Bar label="Short-term" value={reading?.shortTerm} target={target} />
        <Bar label="Integrated" value={reading?.integrated} target={target} strong />
        <div className="lpanel__stats">
          <Stat label="Range" value={`${formatDb(reading?.range)} LU`} />
          <Stat
            label="True peak"
            value={`${formatDb(reading?.truePeak)} dBTP`}
            warn={(reading?.truePeak ?? -Infinity) > target.peak}
          />
          <Stat label="Clips" value={String(reading?.clips ?? 0)} warn={(reading?.clips ?? 0) > 0} />
          <Stat label="Heard" value={formatClock(reading?.seconds ?? 0)} />
        </div>
        {live.length > 0 ? (
          <Verdicts items={live} />
        ) : (
          <p className="lpanel__hint">
            Play to measure what you hear, master bus included. The integrated reading starts over whenever the
            playhead moves; loop the drop to measure just that.
          </p>
        )}
      </section>

      <section className="lpanel__section">
        <div className="lpanel__title">
          <span>Whole song</span>
          <button
            type="button"
            className="lpanel__small"
            onClick={() => void measureSong()}
            disabled={!canMeasure || measuring}
            title="Mix the song as the master export would and measure it, without playing it"
          >
            {measuring ? "Measuring…" : report ? "Measure again" : "Measure"}
          </button>
        </div>
        {error && <p className="lpanel__error">{error}</p>}
        {report ? (
          <SongReport
            report={report}
            target={target}
            settings={settings}
            stale={
              !measuredWith ||
              Math.abs(measuredWith.gain - settings.masterGain) > 1e-4 ||
              measuredWith.limiter !== settings.limiter
            }
            onChange={onChange}
          />
        ) : (
          !error && (
            <p className="lpanel__hint">
              Measures the full mix in a few seconds, as the master export would write it, and works out the master
              volume that reaches the target.
            </p>
          )
        )}
      </section>
    </div>
  );
}

function Bar({
  label,
  value,
  target,
  strong,
}: {
  label: string;
  value: number | null | undefined;
  target: LoudnessTarget;
  strong?: boolean;
}) {
  const near = value !== null && value !== undefined && Math.abs(value - target.lufs) <= ON_TARGET_LU;
  return (
    <div className={`lpanel__bar${strong ? " lpanel__bar--strong" : ""}`}>
      <span className="lpanel__bar-label">{label}</span>
      <span className="lmeter__track lpanel__track">
        <span className={`lmeter__fill${near ? " lmeter__fill--near" : ""}`} style={{ width: `${meterFraction(value) * 100}%` }} />
        <span className="lmeter__target" style={{ left: `${meterFraction(target.lufs) * 100}%` }} />
      </span>
      <span className="lpanel__bar-value">{formatDb(value)}</span>
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <span className={`lpanel__stat${warn ? " lpanel__stat--warn" : ""}`}>
      <span>{label}</span>
      {value}
    </span>
  );
}

function Verdicts({ items }: { items: Verdict[] }) {
  return (
    <ul className="lpanel__verdicts">
      {items.map((item) => (
        <li key={item.text} className={`lpanel__verdict lpanel__verdict--${item.tone}`}>
          {item.text}
        </li>
      ))}
    </ul>
  );
}

const GRAPH_WIDTH = 314;
const GRAPH_HEIGHT = 64;

function SongReport({
  report,
  target,
  settings,
  stale,
  onChange,
}: {
  report: LoudnessReport;
  target: LoudnessTarget;
  settings: BeatSettings;
  stale: boolean;
  onChange: (changes: Partial<BeatSettings>) => void;
}) {
  const { reading, curve, curveStep, matched } = report;
  const targetY = (1 - meterFraction(target.lufs)) * GRAPH_HEIGHT;
  const matchedOther = matched && matched.target !== target.lufs;

  return (
    <>
      <div className="lpanel__stats">
        <Stat label="Integrated" value={`${formatDb(reading.integrated)} LUFS`} />
        <Stat label="Range" value={`${formatDb(reading.range)} LU`} />
        <Stat label="True peak" value={`${formatDb(reading.truePeak)} dBTP`} warn={(reading.truePeak ?? -Infinity) > target.peak} />
        <Stat label="Clips" value={String(reading.clips)} warn={reading.clips > 0} />
      </div>
      <svg
        className="lpanel__graph"
        viewBox={`0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}`}
        width={GRAPH_WIDTH}
        height={GRAPH_HEIGHT}
        role="img"
        aria-label={`Short-term loudness over ${formatClock(curve.length * curveStep)}`}
      >
        {[-6, -12, -18, -24, -30, -36].map((db) => {
          const y = (1 - meterFraction(db)) * GRAPH_HEIGHT;
          return <line key={db} x1={0} x2={GRAPH_WIDTH} y1={y} y2={y} className="lpanel__grid" />;
        })}
        <line x1={0} x2={GRAPH_WIDTH} y1={targetY} y2={targetY} className="lpanel__graph-target" />
        <path d={curvePath(curve, GRAPH_WIDTH, GRAPH_HEIGHT)} className="lpanel__curve" />
        <text x={GRAPH_WIDTH - 2} y={Math.max(9, targetY - 3)} textAnchor="end" className="lpanel__graph-label">
          {formatDb(target.lufs)}
        </text>
      </svg>
      <div className="lpanel__axis">
        <span>0:00</span>
        <span>
          short-term, {METER_FLOOR} to {METER_CEILING} LUFS
        </span>
        <span>{formatClock(curve.length * curveStep)}</span>
      </div>

      {stale || matchedOther ? (
        <p className="lpanel__hint">
          {stale ? "The master has changed since this was measured." : "Measured for a different target."} Measure again
          to see where it stands now.
        </p>
      ) : (
        <>
          <Verdicts items={verdicts(reading, target)} />
          {matched && <Match match={matched} target={target} settings={settings} onChange={onChange} />}
        </>
      )}
    </>
  );
}

function Match({
  match,
  target,
  settings,
  onChange,
}: {
  match: NonNullable<LoudnessReport["matched"]>;
  target: LoudnessTarget;
  settings: BeatSettings;
  onChange: (changes: Partial<BeatSettings>) => void;
}) {
  const gainDb = gainToDb(match.gain);
  const current = gainToDb(settings.masterGain);
  const peak = match.reading.truePeak;
  const peaksOver = peak !== null && peak > target.peak;
  const already = Math.abs(gainDb - current) < 0.05;
  const lufs = formatDb(match.reading.integrated);
  // Changes the master, then measures again to show where it lands.
  const applyAndMeasure = (changes: Partial<BeatSettings>) => {
    onChange(changes);
    void measureSong();
  };

  if (!match.reached) {
    return (
      <p className="lpanel__match">
        {match.gain >= 3.99
          ? `Even the master at +12 dB only reaches ${lufs} LUFS. Turn the tracks up${settings.limiter ? "" : " or switch on the limiter"}.`
          : `The master can't quite reach ${formatDb(target.lufs)} LUFS; the closest is ${lufs} LUFS at ${formatDb(gainDb, true)} dB.`}
      </p>
    );
  }
  if (peaksOver && !settings.limiter) {
    return (
      <div className="lpanel__match">
        <span>
          Reaching {formatDb(target.lufs)} LUFS takes {formatDb(gainDb, true)} dB, which puts the peaks at {formatDb(peak)}{" "}
          dBTP. Switch on the limiter to hold them back.
        </span>
        <button type="button" onClick={() => applyAndMeasure({ limiter: true })}>
          Switch on the limiter
        </button>
      </div>
    );
  }
  return (
    <div className="lpanel__match">
      <span>
        {already
          ? `The master is set to reach ${formatDb(target.lufs)} LUFS.`
          : `Master at ${formatDb(gainDb, true)} dB reaches ${lufs} LUFS, true peak ${formatDb(peak)} dBTP.`}
      </span>
      {!already && (
        <button type="button" className="lpanel__apply" onClick={() => applyAndMeasure({ masterGain: match.gain })}>
          Set master to {formatDb(gainDb, true)} dB
        </button>
      )}
    </div>
  );
}
