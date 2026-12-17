//! A track's insert effects, which shape the sound itself before the reverb
//! and delay: a three-band EQ, distortion, and a compressor.
//!
//! The EQ is three RBJ-cookbook biquads (a low shelf, a sweepable bell, a high
//! shelf). Distortion offers a soft tanh saturation, a hard clip, a wavefolder
//! and a bitcrusher, blended back with the clean signal. The compressor is a
//! stereo-linked feed-forward design with a soft knee, smoothed in decibels.

use serde::{Deserialize, Serialize};

/// The most an EQ band boosts or cuts, in dB.
pub const MAX_EQ_DB: f32 = 12.0;
/// Where the shelves sit.
const LOW_SHELF_HZ: f32 = 120.0;
const HIGH_SHELF_HZ: f32 = 8_000.0;
/// The bell's width: about an octave and a half.
const MID_Q: f32 = 0.9;
pub const MIN_MID_HZ: f32 = 150.0;
pub const MAX_MID_HZ: f32 = 8_000.0;

/// How far the compressor's knee spreads around the threshold, in dB.
const KNEE_DB: f32 = 6.0;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "EqSettings"))]
#[serde(rename_all = "camelCase", default)]
pub struct Equalizer {
    /// Gain below about 120 Hz, in dB.
    pub low: f32,
    /// Gain of the bell at `mid_hz`, in dB.
    pub mid: f32,
    pub mid_hz: f32,
    /// Gain above about 8 kHz, in dB.
    pub high: f32,
}

impl Default for Equalizer {
    fn default() -> Self {
        Self { low: 0.0, mid: 0.0, mid_hz: 1_000.0, high: 0.0 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub enum DriveMode {
    /// Warm tanh saturation: rounds the peaks off.
    #[default]
    Soft,
    /// A hard clip: square-edged and aggressive.
    Hard,
    /// A wavefolder: peaks fold back down, adding metallic harmonics.
    Fold,
    /// Fewer bits and a lower sample rate: lo-fi grit.
    Crush,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "DriveSettings"))]
#[serde(rename_all = "camelCase", default)]
pub struct Drive {
    /// 0 to 1. 0 turns distortion off.
    pub amount: f32,
    pub mode: DriveMode,
    /// How much of the distorted sound is heard, 0 to 1; the rest is clean.
    pub mix: f32,
}

impl Default for Drive {
    fn default() -> Self {
        Self { amount: 0.0, mode: DriveMode::Soft, mix: 1.0 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "CompSettings"))]
#[serde(rename_all = "camelCase", default)]
pub struct Comp {
    /// Level above which it starts turning down, in dBFS.
    pub threshold: f32,
    /// How hard it turns down past the threshold. 1 turns it off.
    pub ratio: f32,
    /// How fast it clamps down, in milliseconds.
    pub attack: f32,
    /// How fast it lets go, in milliseconds.
    pub release: f32,
    /// Gain added afterwards to win back the level, in dB.
    pub makeup: f32,
}

impl Default for Comp {
    fn default() -> Self {
        Self { threshold: -18.0, ratio: 1.0, attack: 10.0, release: 120.0, makeup: 0.0 }
    }
}

fn finite(value: f32, low: f32, high: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        value.clamp(low, high)
    } else {
        fallback
    }
}

impl Equalizer {
    pub fn sanitized(self) -> Self {
        Self {
            low: finite(self.low, -MAX_EQ_DB, MAX_EQ_DB, 0.0),
            mid: finite(self.mid, -MAX_EQ_DB, MAX_EQ_DB, 0.0),
            mid_hz: finite(self.mid_hz, MIN_MID_HZ, MAX_MID_HZ, 1_000.0),
            high: finite(self.high, -MAX_EQ_DB, MAX_EQ_DB, 0.0),
        }
    }

    pub fn is_active(&self) -> bool {
        self.low != 0.0 || self.mid != 0.0 || self.high != 0.0
    }
}

impl Drive {
    pub fn sanitized(self) -> Self {
        Self {
            amount: finite(self.amount, 0.0, 1.0, 0.0),
            mode: self.mode,
            mix: finite(self.mix, 0.0, 1.0, 1.0),
        }
    }

    pub fn is_active(&self) -> bool {
        self.amount > 0.0 && self.mix > 0.0
    }
}

impl Comp {
    pub fn sanitized(self) -> Self {
        Self {
            threshold: finite(self.threshold, -60.0, 0.0, -18.0),
            ratio: finite(self.ratio, 1.0, 20.0, 1.0),
            attack: finite(self.attack, 0.1, 200.0, 10.0),
            release: finite(self.release, 10.0, 2_000.0, 120.0),
            makeup: finite(self.makeup, 0.0, 24.0, 0.0),
        }
    }

    pub fn is_active(&self) -> bool {
        self.ratio > 1.0
    }

    /// How much the compressor turns a steady level down, in dB (zero or
    /// negative), before makeup: its static curve, with a soft knee.
    pub fn reduction_db(&self, level_db: f32) -> f32 {
        let slope = 1.0 / self.ratio - 1.0;
        let over = level_db - self.threshold;
        if 2.0 * over < -KNEE_DB {
            0.0
        } else if 2.0 * over.abs() <= KNEE_DB {
            slope * (over + KNEE_DB / 2.0).powi(2) / (2.0 * KNEE_DB)
        } else {
            slope * over
        }
    }
}

// ---------- Biquads ----------

#[derive(Clone, Copy, Debug, PartialEq)]
struct Coeffs {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
}

const UNITY: Coeffs = Coeffs { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 };

fn normalize(b: [f64; 3], a: [f64; 3]) -> Coeffs {
    Coeffs {
        b0: (b[0] / a[0]) as f32,
        b1: (b[1] / a[0]) as f32,
        b2: (b[2] / a[0]) as f32,
        a1: (a[1] / a[0]) as f32,
        a2: (a[2] / a[0]) as f32,
    }
}

/// A shelf from the RBJ cookbook, with a slope of 1.
fn shelf(high: bool, hz: f32, db: f32, rate: f64) -> Coeffs {
    if db == 0.0 {
        return UNITY;
    }
    let a = 10f64.powf(db as f64 / 40.0);
    let w = std::f64::consts::TAU * (hz as f64).min(rate * 0.45) / rate;
    let (sin, cos) = w.sin_cos();
    let alpha = sin / 2.0 * std::f64::consts::SQRT_2;
    let root = 2.0 * a.sqrt() * alpha;
    if high {
        normalize(
            [
                a * ((a + 1.0) + (a - 1.0) * cos + root),
                -2.0 * a * ((a - 1.0) + (a + 1.0) * cos),
                a * ((a + 1.0) + (a - 1.0) * cos - root),
            ],
            [(a + 1.0) - (a - 1.0) * cos + root, 2.0 * ((a - 1.0) - (a + 1.0) * cos), (a + 1.0) - (a - 1.0) * cos - root],
        )
    } else {
        normalize(
            [
                a * ((a + 1.0) - (a - 1.0) * cos + root),
                2.0 * a * ((a - 1.0) - (a + 1.0) * cos),
                a * ((a + 1.0) - (a - 1.0) * cos - root),
            ],
            [(a + 1.0) + (a - 1.0) * cos + root, -2.0 * ((a - 1.0) + (a + 1.0) * cos), (a + 1.0) + (a - 1.0) * cos - root],
        )
    }
}

/// A peaking bell from the RBJ cookbook.
fn bell(hz: f32, db: f32, q: f32, rate: f64) -> Coeffs {
    if db == 0.0 {
        return UNITY;
    }
    let a = 10f64.powf(db as f64 / 40.0);
    let w = std::f64::consts::TAU * (hz as f64).min(rate * 0.45) / rate;
    let (sin, cos) = w.sin_cos();
    let alpha = sin / (2.0 * q as f64);
    normalize([1.0 + alpha * a, -2.0 * cos, 1.0 - alpha * a], [1.0 + alpha / a, -2.0 * cos, 1.0 - alpha / a])
}

/// One biquad's memory for one channel (transposed direct form II).
#[derive(Clone, Copy, Default)]
struct Biquad {
    z1: f32,
    z2: f32,
}

impl Biquad {
    fn process(&mut self, c: &Coeffs, x: f32) -> f32 {
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        y
    }
}

// ---------- Distortion ----------

/// The drive's shaping for one sample (not crush, which needs memory).
fn shape(mode: DriveMode, amount: f32, x: f32) -> f32 {
    // Up to about 28 dB into the shaper.
    let gain = 1.0 + amount * 24.0;
    // Brings the level back down so turning it up adds grit, not just volume.
    let trim = 1.0 / gain.powf(0.6);
    let v = x * gain;
    match mode {
        DriveMode::Soft => v.tanh() * trim,
        DriveMode::Hard => v.clamp(-1.0, 1.0) * trim,
        DriveMode::Fold => {
            // A triangle fold: unchanged within ±1, folding back beyond.
            let folded = 4.0 * (((v - 1.0) / 4.0).rem_euclid(1.0) - 0.5).abs() - 1.0;
            folded * trim
        }
        DriveMode::Crush => x,
    }
}

// ---------- The chain ----------

/// The running state of a track's EQ, distortion and compressor.
pub struct ToneState {
    rate: f64,
    eq_for: Option<Equalizer>,
    coeffs: [Coeffs; 3],
    filters: [[Biquad; 3]; 2],
    /// The bitcrusher's held sample and how far through the hold it is.
    crush_hold: [f32; 2],
    crush_phase: f32,
    /// The compressor's current gain reduction, in dB.
    reduction: f32,
}

impl ToneState {
    pub fn new(rate: f64) -> Self {
        Self {
            rate,
            eq_for: None,
            coeffs: [UNITY; 3],
            filters: [[Biquad::default(); 3]; 2],
            crush_hold: [0.0; 2],
            crush_phase: 1.0,
            reduction: 0.0,
        }
    }

    pub fn clear(&mut self) {
        self.filters = [[Biquad::default(); 3]; 2];
        self.crush_hold = [0.0; 2];
        self.crush_phase = 1.0;
        self.reduction = 0.0;
    }

    /// How far the compressor is turning the track down right now, in dB.
    pub fn reduction_db(&self) -> f32 {
        -self.reduction
    }

    /// Runs one stereo frame through the EQ, then the distortion, then the compressor.
    pub fn process(&mut self, eq: &Equalizer, drive: &Drive, comp: &Comp, left: f32, right: f32) -> (f32, f32) {
        let mut frame = [left, right];

        if eq.is_active() {
            if self.eq_for != Some(*eq) {
                self.coeffs = [
                    shelf(false, LOW_SHELF_HZ, eq.low, self.rate),
                    bell(eq.mid_hz, eq.mid, MID_Q, self.rate),
                    shelf(true, HIGH_SHELF_HZ, eq.high, self.rate),
                ];
                self.eq_for = Some(*eq);
            }
            for (side, sample) in frame.iter_mut().enumerate() {
                for (band, coeffs) in self.coeffs.iter().enumerate() {
                    *sample = self.filters[side][band].process(coeffs, *sample);
                }
            }
        }

        if drive.is_active() {
            let clean = frame;
            if drive.mode == DriveMode::Crush {
                // Holds each sample for up to 16 frames and rounds it to as few as 3 bits.
                let hold = 1.0 + drive.amount * 15.0;
                self.crush_phase += 1.0;
                if self.crush_phase >= hold {
                    self.crush_phase -= hold;
                    let levels = 2f32.powf(16.0 - drive.amount * 13.0) / 2.0;
                    for side in 0..2 {
                        self.crush_hold[side] = (frame[side] * levels).round() / levels;
                    }
                }
                frame = self.crush_hold;
            } else {
                for sample in frame.iter_mut() {
                    *sample = shape(drive.mode, drive.amount, *sample);
                }
            }
            for side in 0..2 {
                frame[side] = clean[side] + (frame[side] - clean[side]) * drive.mix;
            }
        }

        if comp.is_active() {
            let peak = frame[0].abs().max(frame[1].abs());
            let level = 20.0 * peak.max(1e-6).log10();
            let target = comp.reduction_db(level);
            // Clamping down (more reduction) follows the attack, letting go the release.
            let ms = if target < self.reduction { comp.attack } else { comp.release };
            let coeff = (-1.0 / (ms as f64 * 1e-3 * self.rate)).exp() as f32;
            self.reduction = target + (self.reduction - target) * coeff;
            let gain = 10f32.powf((self.reduction + comp.makeup) / 20.0);
            frame[0] *= gain;
            frame[1] *= gain;
        }

        (frame[0], frame[1])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 48_000.0;

    /// The steady peak a sine at `hz` and `level` comes out at.
    fn response(eq: Equalizer, drive: Drive, comp: Comp, hz: f32, level: f32) -> f32 {
        let mut state = ToneState::new(RATE);
        let mut peak = 0.0f32;
        let frames = RATE as usize / 2;
        for i in 0..frames {
            let x = level * (std::f32::consts::TAU * hz * i as f32 / RATE as f32).sin();
            let (l, _) = state.process(&eq, &drive, &comp, x, x);
            if i > frames / 2 {
                peak = peak.max(l.abs());
            }
        }
        peak
    }

    fn db(x: f32) -> f32 {
        20.0 * x.log10()
    }

    fn eq(low: f32, mid: f32, mid_hz: f32, high: f32) -> Equalizer {
        Equalizer { low, mid, mid_hz, high }
    }

    #[test]
    fn a_flat_eq_and_defaults_change_nothing() {
        assert!(!Equalizer::default().is_active());
        assert!(!Drive::default().is_active());
        assert!(!Comp::default().is_active());
        let mut state = ToneState::new(RATE);
        assert_eq!(state.process(&Equalizer::default(), &Drive::default(), &Comp::default(), 0.3, -0.2), (0.3, -0.2));
    }

    #[test]
    fn each_band_moves_its_own_part_of_the_spectrum() {
        let (d, c) = (Drive::default(), Comp::default());
        let low = eq(9.0, 0.0, 1_000.0, 0.0);
        assert!((db(response(low, d, c, 40.0, 0.25) / 0.25) - 9.0).abs() < 0.6, "low shelf lifts the lows");
        assert!(db(response(low, d, c, 5_000.0, 0.25) / 0.25).abs() < 0.3, "and leaves the highs");

        let bell = eq(0.0, -10.0, 2_000.0, 0.0);
        assert!((db(response(bell, d, c, 2_000.0, 0.25) / 0.25) + 10.0).abs() < 0.3, "the bell cuts at its centre");
        assert!(db(response(bell, d, c, 100.0, 0.25) / 0.25).abs() < 0.5, "not far away");

        let high = eq(0.0, 0.0, 1_000.0, 6.0);
        assert!((db(response(high, d, c, 16_000.0, 0.25) / 0.25) - 6.0).abs() < 0.6);
        assert!(db(response(high, d, c, 100.0, 0.25) / 0.25).abs() < 0.3);
    }

    #[test]
    fn distortion_adds_harmonics_and_keeps_peaks_in_check() {
        for mode in [DriveMode::Soft, DriveMode::Hard, DriveMode::Fold, DriveMode::Crush] {
            let drive = Drive { amount: 0.7, mode, mix: 1.0 };
            let mut state = ToneState::new(RATE);
            let hz = 200.0;
            let frames = 4_800;
            let mut out = Vec::with_capacity(frames);
            let (mut sin, mut cos) = (0.0f64, 0.0f64);
            for i in 0..frames {
                let w = std::f64::consts::TAU * hz * i as f64 / RATE;
                let x = 0.8 * w.sin() as f32;
                let (y, _) = state.process(&Equalizer::default(), &drive, &Comp::default(), x, x);
                assert!(y.abs() <= 1.0, "{mode:?} peaks at {y}");
                sin += y as f64 * w.sin();
                cos += y as f64 * w.cos();
                out.push(y as f64);
            }
            // Take away the best-fitting tone at the input's pitch; what is left was added.
            let (a, b) = (2.0 * sin / frames as f64, 2.0 * cos / frames as f64);
            let (mut total, mut added) = (0.0, 0.0);
            for (i, y) in out.iter().enumerate() {
                let w = std::f64::consts::TAU * hz * i as f64 / RATE;
                total += y * y;
                added += (y - a * w.sin() - b * w.cos()).powi(2);
            }
            assert!(added > total * 0.005, "{mode:?} should add harmonics: {added} of {total}");
        }
    }

    #[test]
    fn the_mix_blends_back_the_clean_sound() {
        let mut state = ToneState::new(RATE);
        let half = Drive { amount: 1.0, mode: DriveMode::Hard, mix: 0.5 };
        let (y, _) = state.process(&Equalizer::default(), &half, &Comp::default(), 0.5, 0.5);
        let shaped = shape(DriveMode::Hard, 1.0, 0.5);
        assert!((y - (0.5 + shaped) / 2.0).abs() < 1e-6);
    }

    #[test]
    fn the_fold_wraps_back_past_full_scale() {
        // Unchanged inside ±1 (before the trim), folded beyond.
        let trim = |amount: f32| 1.0 / (1.0 + amount * 24.0f32).powf(0.6);
        assert!((shape(DriveMode::Fold, 0.0, 0.5) - 0.5).abs() < 1e-6);
        let gain = 1.0 + 0.5 * 24.0;
        let x = 1.5 / gain;
        assert!((shape(DriveMode::Fold, 0.5, x) / trim(0.5) - 0.5).abs() < 1e-4, "1.5 folds to 0.5");
    }

    #[test]
    fn the_compressor_follows_its_curve() {
        let comp = Comp { threshold: -20.0, ratio: 4.0, attack: 1.0, release: 50.0, makeup: 0.0 };
        assert_eq!(comp.reduction_db(-40.0), 0.0, "below the knee, untouched");
        assert!((comp.reduction_db(0.0) + 15.0).abs() < 1e-4, "20 dB over at 4:1 comes out 5 dB over");
        let knee = comp.reduction_db(-20.0);
        assert!(knee < 0.0 && knee > -1.0, "softly in the knee: {knee}");

        let quiet = response(Equalizer::default(), Drive::default(), comp, 500.0, 0.01);
        assert!((quiet - 0.01).abs() < 1e-3, "quiet signals pass: {quiet}");
        let loud = db(response(Equalizer::default(), Drive::default(), comp, 500.0, 1.0));
        assert!((loud + 15.0).abs() < 1.5, "a full-scale sine comes out near -15 dB: {loud}");

        let made_up = Comp { makeup: 6.0, ..comp };
        let louder = db(response(Equalizer::default(), Drive::default(), made_up, 500.0, 1.0));
        assert!((louder - loud - 6.0).abs() < 0.5);
    }

    #[test]
    fn the_compressor_clamps_by_its_attack_and_lets_go_by_its_release() {
        let comp = Comp { threshold: -30.0, ratio: 10.0, attack: 5.0, release: 200.0, makeup: 0.0 };
        let mut state = ToneState::new(RATE);
        let run = |state: &mut ToneState, level: f32, ms: f64| {
            for _ in 0..(ms * RATE / 1000.0) as usize {
                state.process(&Equalizer::default(), &Drive::default(), &comp, level, level);
            }
            state.reduction_db()
        };
        let early = run(&mut state, 1.0, 1.0);
        let settled = run(&mut state, 1.0, 50.0);
        assert!(early > 3.0 && early < settled, "clamping down: {early} then {settled}");
        assert!(settled > 25.0, "about 27 dB of reduction: {settled}");
        let letting_go = run(&mut state, 0.0, 100.0);
        assert!(letting_go > 5.0 && letting_go < settled, "still recovering after 100 ms: {letting_go}");
        assert!(run(&mut state, 0.0, 2_000.0) < 0.1, "and back to nothing");
    }

    #[test]
    fn nonsense_is_tamed() {
        let eq = Equalizer { low: f32::NAN, mid: 99.0, mid_hz: 1.0, high: -99.0 }.sanitized();
        assert_eq!(eq, Equalizer { low: 0.0, mid: MAX_EQ_DB, mid_hz: MIN_MID_HZ, high: -MAX_EQ_DB });
        let comp = Comp { threshold: 5.0, ratio: 0.5, attack: f32::INFINITY, release: 0.0, makeup: -3.0 }.sanitized();
        assert_eq!((comp.threshold, comp.ratio, comp.attack, comp.release, comp.makeup), (0.0, 1.0, 10.0, 10.0, 0.0));
        assert!(!comp.is_active());
    }
}
