import { presetOf, SYNTH_PRESETS, WAVES } from "../lib/synthPatch";
import type { SynthPatch } from "../types";

interface Props {
  patch: SynthPatch;
  onChange: (patch: SynthPatch) => void;
}

/** Seconds as the panel shows them: milliseconds when short. */
function time(seconds: number): string {
  return seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(2)} s`;
}

function hz(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)} kHz` : `${Math.round(value)} Hz`;
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function steps(value: number): string {
  if (value % 16 === 0) return `${value / 16} bar${value === 16 ? "" : "s"}`;
  if (value % 4 === 0) return `${value / 4} beat${value === 4 ? "" : "s"}`;
  return `${value}/16`;
}

// The cutoff slider runs on a log scale, as hearing does: 0..1 maps 40 Hz..18 kHz.
const LOW_HZ = 40;
const HIGH_HZ = 18000;
const toCutoff = (x: number) => LOW_HZ * Math.pow(HIGH_HZ / LOW_HZ, x);
const fromCutoff = (value: number) => Math.log(value / LOW_HZ) / Math.log(HIGH_HZ / LOW_HZ);

/** The EDM synth's controls, shown under a pattern row that plays it. */
export function SynthPatchEditor({ patch, onChange }: Props) {
  const set = (changes: Partial<SynthPatch>) => onChange({ ...patch, ...changes });
  const preset = presetOf(patch);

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
    <label className="synth__control" title={title}>
      <span className="synth__label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => apply(Number(event.target.value))}
        aria-label={label}
      />
      <span className="synth__value">{shown}</span>
    </label>
  );

  return (
    <div className="synth" role="group" aria-label="Synth settings">
      <div className="synth__group">
        <span className="synth__heading">Oscillator</span>
        <div className="synth__waves" role="radiogroup" aria-label="Wave">
          {WAVES.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className={`btn btn--small${patch.wave === value ? " synth__wave--on" : ""}`}
              onClick={() => set({ wave: value })}
              aria-pressed={patch.wave === value}
            >
              {label}
            </button>
          ))}
        </div>
        {slider("Voices", patch.voices, patch.voices === 7 && patch.wave === "saw" ? "supersaw" : String(patch.voices), 1, 7, 1, (voices) => set({ voices }), "How many oscillators are stacked. Seven detuned saws make a supersaw.")}
        {slider("Detune", patch.detune, percent(patch.detune), 0, 1, 0.01, (detune) => set({ detune }), "How far the stacked oscillators drift apart in pitch: thicker and wider.")}
        {slider("Width", patch.width, percent(patch.width), 0, 1, 0.01, (width) => set({ width }), "How far the stacked oscillators spread across left and right.")}
        {slider("Sub", patch.sub, patch.sub > 0 ? percent(patch.sub) : "off", 0, 1, 0.01, (sub) => set({ sub }), "A sine an octave below, for weight.")}
      </div>

      <div className="synth__group">
        <span className="synth__heading">Filter</span>
        {slider("Cutoff", fromCutoff(patch.cutoff), hz(patch.cutoff), 0, 1, 0.001, (x) => set({ cutoff: Math.round(toCutoff(x)) }), "Where the low-pass filter starts cutting the highs: lower is darker.")}
        {slider("Resonance", patch.resonance, percent(patch.resonance), 0, 1, 0.01, (resonance) => set({ resonance }), "How much the filter rings at its cutoff: high is squelchy, as in acid.")}
        {slider("Env amount", patch.envAmount, percent(patch.envAmount), 0, 1, 0.01, (envAmount) => set({ envAmount }), "How far the envelope opens the filter on each note: the 'pluck' and 'wow'.")}
      </div>

      <div className="synth__group">
        <span className="synth__heading">Envelope</span>
        {slider("Attack", patch.attack, time(patch.attack), 0, 2, 0.001, (attack) => set({ attack }), "How long each note takes to fade in: long for pads, short for plucks.")}
        {slider("Decay", patch.decay, time(patch.decay), 0, 2, 0.001, (decay) => set({ decay }), "How long it takes to fall to the sustain level.")}
        {slider("Sustain", patch.sustain, percent(patch.sustain), 0, 1, 0.01, (sustain) => set({ sustain }), "The level held while the note is down. 0 makes every note a pluck.")}
        {slider("Release", patch.release, time(patch.release), 0, 4, 0.001, (release) => set({ release }), "How long each note fades after it is let go.")}
        {slider("Length", patch.length, steps(patch.length), 0.25, 32, 0.25, (length) => set({ length }), "How long each note is held, in sixteenth steps.")}
        {slider("Glide", patch.glide ?? 0.08, time(patch.glide ?? 0.08), 0.005, 1, 0.005, (glide) => set({ glide }), "How long a slid step takes to bend into its note. Mark steps to slide with Slide mode in the toolbar.")}
      </div>

      <div className="synth__presets">
        <span className="synth__label">Start from</span>
        {SYNTH_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`btn btn--small${preset?.id === p.id ? " synth__wave--on" : ""}`}
            onClick={() => onChange(p.patch)}
          >
            {p.label}
          </button>
        ))}
      </div>
    </div>
  );
}
