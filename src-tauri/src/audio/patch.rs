//! The EDM synth: a subtractive synthesiser with the controls electronic music
//! is made with. One to seven detuned oscillators (a supersaw at seven), a sub
//! an octave down, a resonant low-pass filter with its own envelope, and an
//! attack-decay-sustain-release envelope on the level. Notes are held for a
//! number of sixteenth steps, then released, so pads sustain and plucks snap.
//!
//! Oscillators are band-limited with polyBLEP, so high leads don't alias.
//!
//! A note can slide into the next without starting again (see
//! `render_phrase`): the envelope carries on and the pitch bends over the
//! patch's glide time, as on a 303 acid line or a gliding bass.

use std::f32::consts::TAU;

use serde::Deserialize;

/// Peak level each rendered note is normalised to, as the built-in voices are.
const NOTE_PEAK: f32 = 0.9;

/// The most oscillators a patch stacks: seven makes the classic supersaw.
pub const MAX_VOICES: u32 = 7;

/// The widest detune between the outermost oscillators, in semitones.
const MAX_DETUNE_SEMITONES: f32 = 0.8;

/// How often the filter is retuned as its envelope moves, in frames.
const FILTER_UPDATE: usize = 16;

/// The longest a note sounds, release included, in seconds.
const MAX_NOTE_SECONDS: f32 = 20.0;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "SynthWave"))]
#[serde(rename_all = "camelCase")]
pub enum Wave {
    Saw,
    Square,
    Triangle,
    Sine,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "SynthPatch"))]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub wave: Wave,
    /// How many oscillators are stacked, 1 to 7. Seven saws is a supersaw.
    #[serde(default = "one")]
    pub voices: u32,
    /// How far the stacked oscillators spread in pitch, 0 to 1.
    #[serde(default)]
    pub detune: f32,
    /// How far the stacked oscillators spread across left and right, 0 to 1.
    #[serde(default = "half")]
    pub width: f32,
    /// A sine an octave below, 0 to 1: weight under a bass or a lead.
    #[serde(default)]
    pub sub: f32,
    /// Seconds to reach full level.
    #[serde(default = "quick")]
    pub attack: f32,
    /// Seconds to fall from full level to the sustain level.
    #[serde(default = "point_three")]
    pub decay: f32,
    /// The level held while the note is down, 0 to 1.
    #[serde(default = "point_seven")]
    pub sustain: f32,
    /// Seconds to fade out once the note is let go.
    #[serde(default = "point_three")]
    pub release: f32,
    /// How long each note is held, in sixteenth steps.
    #[serde(default = "two")]
    pub length: f32,
    /// The filter's cutoff with its envelope closed, in Hz.
    #[serde(default = "open")]
    pub cutoff: f32,
    /// How much the filter rings at its cutoff, 0 to 1.
    #[serde(default)]
    pub resonance: f32,
    /// How far the envelope opens the filter, 0 to 1 (up to six octaves).
    #[serde(default)]
    pub env_amount: f32,
    /// Seconds a slide takes to reach its note.
    #[serde(default = "glide")]
    #[cfg_attr(test, ts(optional, as = "Option<f32>"))]
    pub glide: f32,
}

fn glide() -> f32 {
    0.08
}

/// The longest glide offered, in seconds.
pub const MAX_GLIDE: f32 = 1.0;

fn one() -> u32 {
    1
}
fn half() -> f32 {
    0.5
}
fn quick() -> f32 {
    0.005
}
fn point_three() -> f32 {
    0.3
}
fn point_seven() -> f32 {
    0.7
}
fn two() -> f32 {
    2.0
}
fn open() -> f32 {
    18_000.0
}

fn finite(value: f32, low: f32, high: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        value.clamp(low, high)
    } else {
        fallback
    }
}

impl Patch {
    /// Keeps every setting finite and inside the range the UI offers.
    pub fn sanitized(self) -> Self {
        Self {
            wave: self.wave,
            voices: self.voices.clamp(1, MAX_VOICES),
            detune: finite(self.detune, 0.0, 1.0, 0.0),
            width: finite(self.width, 0.0, 1.0, 0.5),
            sub: finite(self.sub, 0.0, 1.0, 0.0),
            attack: finite(self.attack, 0.0, 4.0, 0.005),
            decay: finite(self.decay, 0.0, 4.0, 0.3),
            sustain: finite(self.sustain, 0.0, 1.0, 0.7),
            release: finite(self.release, 0.0, 6.0, 0.3),
            length: finite(self.length, 0.25, 64.0, 2.0),
            cutoff: finite(self.cutoff, 40.0, 20_000.0, 18_000.0),
            resonance: finite(self.resonance, 0.0, 1.0, 0.0),
            env_amount: finite(self.env_amount, 0.0, 1.0, 0.0),
            glide: finite(self.glide, 0.005, MAX_GLIDE, 0.08),
        }
    }
}

/// The attack-decay-sustain-release level at `t` seconds into a note held
/// for `held` seconds.
fn envelope(patch: &Patch, t: f32, held: f32) -> f32 {
    let at = |t: f32| -> f32 {
        if t < patch.attack {
            t / patch.attack.max(1e-6)
        } else if t < patch.attack + patch.decay {
            let x = (t - patch.attack) / patch.decay.max(1e-6);
            1.0 - (1.0 - patch.sustain) * x
        } else {
            patch.sustain
        }
    };
    if t < held {
        at(t)
    } else {
        // Released from wherever the envelope had got to, so a note let go
        // mid-attack doesn't jump up first.
        let from = at(held);
        let x = (t - held) / patch.release.max(1e-6);
        from * (1.0 - x).max(0.0)
    }
}

/// polyBLEP: smooths the jump in a naive saw or square so it doesn't alias.
fn blep(phase: f32, step: f32) -> f32 {
    if phase < step {
        let t = phase / step;
        t + t - t * t - 1.0
    } else if phase > 1.0 - step {
        let t = (phase - 1.0) / step;
        t * t + t + t + 1.0
    } else {
        0.0
    }
}

fn oscillator(wave: Wave, phase: f32, step: f32) -> f32 {
    match wave {
        Wave::Saw => 2.0 * phase - 1.0 - blep(phase, step),
        Wave::Square => {
            let naive = if phase < 0.5 { 1.0 } else { -1.0 };
            naive + blep(phase, step) - blep((phase + 0.5).fract(), step)
        }
        Wave::Triangle => 1.0 - 4.0 * (phase - 0.5).abs(),
        Wave::Sine => (TAU * phase).sin(),
    }
}

/// A resonant state-variable low-pass (Chamberlin, run twice per frame so it
/// stays stable up high), which sweeps smoothly as its cutoff moves.
struct Filter {
    low: f32,
    band: f32,
}

impl Filter {
    fn process(&mut self, input: f32, f: f32, damping: f32) -> f32 {
        for _ in 0..2 {
            let high = input - self.low - damping * self.band;
            self.band += f * high;
            self.low += f * self.band;
        }
        self.low
    }
}

fn filter_coefficient(cutoff: f32, rate: f32) -> f32 {
    // Oversampled twice, so the usable range runs to a quarter of the rate.
    let cutoff = cutoff.clamp(20.0, rate * 0.24);
    2.0 * (std::f32::consts::PI * cutoff / (rate * 2.0)).sin()
}

/// Renders one note of `patch`: `note` is a MIDI note number, and `step` the
/// length of a sixteenth step in seconds. Returns left and right.
pub fn render(patch: &Patch, note: f32, step: f64, rate: u32) -> (Vec<f32>, Vec<f32>) {
    render_phrase(patch, &[(0.0, note)], step, rate)
}

/// Where a phrase's pitch is, frame by frame: on its first note, then
/// bending to each next one over the glide time as its moment comes.
struct Glide<'a> {
    notes: &'a [(f32, f32)],
    next: usize,
    from: f32,
    to: f32,
    since: f32,
    time: f32,
}

impl<'a> Glide<'a> {
    fn new(notes: &'a [(f32, f32)], time: f32) -> Self {
        let first = notes.first().map(|n| n.1).unwrap_or(60.0);
        Self { notes, next: 1, from: first, to: first, since: 0.0, time }
    }

    /// The pitch, as a MIDI note, at `t` seconds into the phrase.
    fn at(&mut self, t: f32) -> f32 {
        while self.next < self.notes.len() && t >= self.notes[self.next].0 {
            // Starts from wherever the last slide had got to.
            self.from = self.current(self.notes[self.next].0);
            self.to = self.notes[self.next].1;
            self.since = self.notes[self.next].0;
            self.next += 1;
        }
        self.current(t)
    }

    fn current(&self, t: f32) -> f32 {
        let x = ((t - self.since) / self.time.max(1e-4)).clamp(0.0, 1.0);
        self.from + (self.to - self.from) * x
    }
}

/// Renders a note that slides into others without starting again: `notes`
/// are (seconds in, MIDI note), the first at 0. The envelope starts once and
/// is held until the last note's own length is up.
pub fn render_phrase(patch: &Patch, notes: &[(f32, f32)], step: f64, rate: u32) -> (Vec<f32>, Vec<f32>) {
    let patch = patch.sanitized();
    let rate_f = rate.max(8_000) as f32;
    let last = notes.last().map(|n| n.0.max(0.0)).unwrap_or(0.0);
    let held = last + (patch.length as f64 * step) as f32;
    let mut glide = Glide::new(notes, patch.glide);
    let mut freq;
    let seconds = (held + patch.release).min(MAX_NOTE_SECONDS.max(last + 1.0)).max(0.01);
    let frames = (seconds * rate_f).round() as usize;

    // Spread the stack evenly across the detune and across the stereo field;
    // the starting phases are fixed but scattered, so every render matches.
    let voices = patch.voices as usize;
    let spread = patch.detune * MAX_DETUNE_SEMITONES;
    let stack: Vec<(f32, f32, f32)> = (0..voices)
        .map(|v| {
            let position = if voices == 1 { 0.0 } else { v as f32 / (voices - 1) as f32 * 2.0 - 1.0 };
            let ratio = 2f32.powf(position * spread * 0.5 / 12.0);
            let pan = position * patch.width;
            let phase = ((v as f32 * 0.618_034) + 0.13).fract();
            (ratio, pan, phase)
        })
        .collect();
    let mut phases: Vec<f32> = stack.iter().map(|(_, _, phase)| *phase).collect();
    let gains: Vec<(f32, f32)> = stack
        .iter()
        .map(|(_, pan, _)| ((1.0 - pan).min(1.0), (1.0 + pan).min(1.0)))
        .collect();
    let mut sub_phase = 0.0f32;

    let damping = 2.0 - 1.9 * patch.resonance;
    let mut filters = [Filter { low: 0.0, band: 0.0 }, Filter { low: 0.0, band: 0.0 }];
    let mut f = filter_coefficient(patch.cutoff, rate_f);
    let filtered = patch.cutoff < 19_000.0 || patch.env_amount > 0.0 || patch.resonance > 0.0;

    let mut left = Vec::with_capacity(frames);
    let mut right = Vec::with_capacity(frames);
    let level = 1.0 / (voices as f32).sqrt();
    for i in 0..frames {
        let t = i as f32 / rate_f;
        let env = envelope(&patch, t, held);
        freq = 440.0 * 2f32.powf((glide.at(t) - 69.0) / 12.0);

        let mut l = 0.0f32;
        let mut r = 0.0f32;
        for ((phase, (ratio, _, _)), (gl, gr)) in phases.iter_mut().zip(&stack).zip(&gains) {
            let step = (freq * ratio / rate_f).min(0.5);
            let sample = oscillator(patch.wave, *phase, step);
            *phase = (*phase + step).fract();
            l += sample * gl;
            r += sample * gr;
        }
        l *= level;
        r *= level;
        if patch.sub > 0.0 {
            sub_phase = (sub_phase + freq * 0.5 / rate_f).fract();
            let sub = (TAU * sub_phase).sin() * patch.sub;
            l += sub;
            r += sub;
        }

        if filtered {
            if i % FILTER_UPDATE == 0 {
                // The filter's envelope follows the level's shape.
                let cutoff = patch.cutoff * 2f32.powf(6.0 * patch.env_amount * env);
                f = filter_coefficient(cutoff, rate_f);
            }
            l = filters[0].process(l, f, damping);
            r = filters[1].process(r, f, damping);
        }

        left.push(l * env);
        right.push(r * env);
    }

    // A short fade at the very end, in case the release was cut by the limit.
    let fade = ((0.004 * rate_f) as usize).min(frames);
    for k in 0..fade {
        let gain = 1.0 - (k as f32 + 1.0) / fade.max(1) as f32;
        left[frames - fade + k] *= gain;
        right[frames - fade + k] *= gain;
    }

    let peak = left.iter().chain(&right).fold(0.0f32, |m, s| m.max(s.abs()));
    if peak > 1e-9 {
        let scale = NOTE_PEAK / peak;
        left.iter_mut().chain(right.iter_mut()).for_each(|s| *s *= scale);
    }
    (left, right)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;
    /// A sixteenth at 120 BPM.
    const STEP: f64 = 0.125;

    fn patch(wave: Wave) -> Patch {
        Patch {
            wave,
            voices: 1,
            detune: 0.0,
            width: 0.5,
            sub: 0.0,
            attack: 0.005,
            decay: 0.3,
            sustain: 0.7,
            release: 0.3,
            length: 2.0,
            cutoff: 18_000.0,
            resonance: 0.0,
            env_amount: 0.0,
            glide: 0.08,
        }
    }

    fn rms(samples: &[f32]) -> f32 {
        (samples.iter().map(|s| s * s).sum::<f32>() / samples.len().max(1) as f32).sqrt()
    }

    /// Counts upward zero crossings, to read the pitch.
    fn crossings(samples: &[f32]) -> usize {
        samples.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count()
    }

    #[test]
    fn notes_last_their_length_plus_the_release() {
        let (left, right) = render(&patch(Wave::Saw), 60.0, STEP, RATE);
        assert_eq!(left.len(), right.len());
        let expected = ((2.0 * STEP + 0.3) * RATE as f64).round() as usize;
        assert_eq!(left.len(), expected);
        assert!(left.iter().all(|s| s.is_finite() && s.abs() <= NOTE_PEAK + 1e-4));
    }

    #[test]
    fn plays_the_note_asked_for() {
        let mut sine = patch(Wave::Sine);
        sine.length = 8.0;
        let (left, _) = render(&sine, 69.0, STEP, RATE);
        // Half a second of A4 is 220 cycles.
        let count = crossings(&left[0..RATE as usize / 2]);
        assert!((218..=222).contains(&count), "{count} crossings");
    }

    #[test]
    fn the_envelope_shapes_the_level() {
        let mut pad = patch(Wave::Saw);
        pad.attack = 0.2;
        pad.sustain = 0.5;
        pad.length = 8.0;
        let (left, _) = render(&pad, 60.0, STEP, RATE);
        let window = |from: f32| {
            let start = (from * RATE as f32) as usize;
            rms(&left[start..start + 480])
        };
        assert!(window(0.0) < window(0.19), "rises through the attack");
        assert!(window(0.8) < window(0.2), "falls to the sustain level");
        assert!(window(1.15) < window(0.8) * 0.6, "fades after the note is let go");
    }

    #[test]
    fn a_supersaw_is_wide_and_a_single_saw_is_not() {
        let mut wide = patch(Wave::Saw);
        wide.voices = 7;
        wide.detune = 0.6;
        wide.width = 1.0;
        let (l, r) = render(&wide, 60.0, STEP, RATE);
        let difference: Vec<f32> = l.iter().zip(&r).map(|(a, b)| a - b).collect();
        assert!(rms(&difference) > 0.05, "left and right differ");

        let (l, r) = render(&patch(Wave::Saw), 60.0, STEP, RATE);
        assert_eq!(l, r, "one voice sits in the middle");
    }

    #[test]
    fn a_closed_filter_darkens_and_the_envelope_opens_it() {
        let bright = render(&patch(Wave::Saw), 48.0, STEP, RATE).0;
        let mut dark = patch(Wave::Saw);
        dark.cutoff = 200.0;
        let dark_out = render(&dark, 48.0, STEP, RATE).0;
        // High frequencies show up as sample-to-sample movement.
        let edge = |s: &[f32]| rms(&s.windows(2).map(|w| w[1] - w[0]).collect::<Vec<_>>());
        assert!(edge(&dark_out) < edge(&bright) * 0.5);

        let mut swept = dark;
        swept.env_amount = 1.0;
        assert!(edge(&render(&swept, 48.0, STEP, RATE).0) > edge(&dark_out));
    }

    #[test]
    fn the_sub_adds_an_octave_below() {
        let mut thin = patch(Wave::Sine);
        thin.length = 8.0;
        let mut heavy = thin;
        heavy.sub = 1.0;
        // How much of the output lines up with a sine an octave below A3.
        let octave_below = |p: &Patch| {
            let (left, _) = render(p, 57.0, STEP, RATE);
            let (mut re, mut im) = (0.0f32, 0.0f32);
            for (i, s) in left[..RATE as usize / 2].iter().enumerate() {
                let angle = TAU * 110.0 * i as f32 / RATE as f32;
                re += s * angle.cos();
                im += s * angle.sin();
            }
            (re * re + im * im).sqrt()
        };
        assert!(octave_below(&heavy) > octave_below(&thin) * 10.0);
    }

    #[test]
    fn nonsense_is_tamed() {
        let mut wild = patch(Wave::Square);
        wild.voices = 99;
        wild.attack = f32::NAN;
        wild.length = -3.0;
        wild.cutoff = f32::INFINITY;
        let tame = wild.sanitized();
        assert_eq!(tame.voices, MAX_VOICES);
        assert_eq!(tame.attack, 0.005);
        assert_eq!(tame.length, 0.25);
        assert_eq!(tame.cutoff, 18_000.0);
        let (left, _) = render(&wild, 60.0, STEP, RATE);
        assert!(left.iter().all(|s| s.is_finite()));
    }

    #[test]
    fn a_phrase_holds_one_envelope_and_glides_between_its_notes() {
        let mut sine = patch(Wave::Sine);
        sine.decay = 0.0;
        sine.sustain = 1.0;
        sine.release = 0.01;
        sine.length = 1.0;
        sine.glide = 0.05;
        let (left, _) = render_phrase(&sine, &[(0.0, 57.0), (0.25, 69.0)], STEP, RATE);
        let rate = RATE as usize;
        // Held until the last note's length is up: 0.25 s + one step.
        let seconds = left.len() as f64 / RATE as f64;
        assert!(seconds > 0.37 && seconds < 0.4, "{seconds} s long");
        let freq = |from: f64, to: f64| {
            crossings(&left[(from * rate as f64) as usize..(to * rate as f64) as usize]) as f64 / (to - from)
        };
        assert!((freq(0.05, 0.24) - 220.0).abs() < 8.0);
        assert!((freq(0.31, 0.37) - 440.0).abs() < 20.0);
    }

    #[test]
    fn glide_defaults_for_older_patches() {
        let old: Patch = serde_json::from_str(r#"{"wave": "saw"}"#).unwrap();
        assert_eq!(old.glide, 0.08);
        assert_eq!(Patch { glide: 9.0, ..old }.sanitized().glide, MAX_GLIDE);
    }
}
