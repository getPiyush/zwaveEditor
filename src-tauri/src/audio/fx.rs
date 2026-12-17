//! Per-track effects: a reverb and a feedback delay, mixed back in with a wet
//! and a dry level. Live playback and the master export run the same code, so
//! an export sounds like what was played.
//!
//! Ducking is tempo-synced sidechain-style "pumping": the track dips on every
//! beat of the session grid and swells back up, as it would if a four-on-the-
//! floor kick drove a compressor on it.
//!
//! Automation lanes change a setting over the track's length: its volume, and
//! the cutoffs of a low-pass and a high-pass filter, so a track can fade, or
//! open up through a build and drop into full brightness.
//!
//! Ahead of all that sit the inserts (see `tone`): an EQ, distortion and a
//! compressor, which shape the track itself.
//!
//! The reverb is a Freeverb-style network (eight damped combs into four
//! allpasses per side). The delay is a stereo echo whose repeats darken a
//! little each time round, as tape and analogue delays do.

use serde::{Deserialize, Serialize};

use super::tone::{Comp, Drive, Equalizer, ToneState};

/// The longest delay time offered, in seconds.
pub const MAX_DELAY_SECONDS: f32 = 2.0;

/// The most a delay feeds back. Below 1 so the repeats always die away.
const MAX_FEEDBACK: f32 = 0.9;

/// Freeverb's tunings, in samples at 44.1 kHz; scaled for other rates.
const COMB_TUNING: [usize; 8] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNING: [usize; 4] = [556, 441, 341, 225];
/// The right side's delays run this much longer, which is what makes it wide.
const STEREO_SPREAD: usize = 23;
const TUNING_RATE: f64 = 44_100.0;

/// How much input reaches the combs: low, because eight of them sum.
const REVERB_INPUT: f32 = 0.015;
/// Brings the reverb back up to roughly the level of the dry signal.
const REVERB_OUTPUT: f32 = 3.0;
const REVERB_DAMPING: f32 = 0.2;
const ALLPASS_FEEDBACK: f32 = 0.5;
/// How much each delay repeat is darkened: a one-pole low-pass in the loop.
const DELAY_DAMPING: f32 = 0.3;

/// How long the duck takes to reach its depth, in seconds: quick, but not so
/// quick that the dip clicks.
const DUCK_ATTACK_SECONDS: f64 = 0.004;
/// The range offered for how long the duck takes to recover, in beats.
pub const MIN_DUCK_RELEASE: f32 = 0.05;
pub const MAX_DUCK_RELEASE: f32 = 1.0;

/// The longest tail added after a track's end, so a huge reverb doesn't make
/// the session minutes long.
const MAX_TAIL_SECONDS: f64 = 12.0;

/// The low-pass sweeps between these, on a log scale: 0 is dark, 1 wide open.
const LOWPASS_LOW_HZ: f32 = 40.0;
const LOWPASS_HIGH_HZ: f32 = 20_000.0;
/// The high-pass sweeps between these: 0 lets everything through, 1 is thin.
const HIGHPASS_LOW_HZ: f32 = 20.0;
const HIGHPASS_HIGH_HZ: f32 = 8_000.0;
/// How often the filters are retuned as a lane moves, in frames.
const FILTER_UPDATE: u32 = 32;

/// What an automation lane changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "AutomationParam"))]
#[serde(rename_all = "camelCase")]
pub enum Param {
    /// The track's level: 1 as it is, 0 silent.
    Volume,
    /// A low-pass filter's cutoff: 1 open, 0 dark.
    Lowpass,
    /// A high-pass filter's cutoff: 0 open, 1 thin.
    Highpass,
}

/// One point on a lane.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "AutomationPoint"))]
pub struct Point {
    /// Seconds from the start of the track, so it moves with the track.
    pub time: f32,
    /// 0 to 1; what it means depends on the lane's setting.
    pub value: f32,
}

/// A setting changing over time: straight lines between its points, holding
/// the first point's value before it and the last's after it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "AutomationLane"))]
pub struct Lane {
    pub param: Param,
    pub points: Vec<Point>,
}

impl Lane {
    fn sanitized(mut self) -> Self {
        self.points.retain(|p| p.time.is_finite() && p.value.is_finite());
        for point in &mut self.points {
            point.time = point.time.max(0.0);
            point.value = point.value.clamp(0.0, 1.0);
        }
        self.points.sort_by(|a, b| a.time.total_cmp(&b.time));
        self
    }

    /// The lane's value at `time` seconds into the track.
    pub fn value_at(&self, time: f64) -> f32 {
        let time = time as f32;
        let points = &self.points;
        match points.len() {
            0 => self.param.neutral(),
            _ if time <= points[0].time => points[0].value,
            n if time >= points[n - 1].time => points[n - 1].value,
            _ => {
                let after = points.partition_point(|p| p.time <= time);
                let (a, b) = (points[after - 1], points[after]);
                let span = (b.time - a.time).max(1e-6);
                a.value + (b.value - a.value) * (time - a.time) / span
            }
        }
    }

    /// Whether the lane ever moves its setting away from where it rests.
    fn is_active(&self) -> bool {
        self.points.iter().any(|p| (p.value - self.param.neutral()).abs() > 1e-4)
    }
}

impl Param {
    /// The value at which the setting changes nothing.
    pub fn neutral(self) -> f32 {
        match self {
            Param::Volume | Param::Lowpass => 1.0,
            Param::Highpass => 0.0,
        }
    }
}

fn lowpass_hz(value: f32) -> f32 {
    LOWPASS_LOW_HZ * (LOWPASS_HIGH_HZ / LOWPASS_LOW_HZ).powf(value)
}

fn highpass_hz(value: f32) -> f32 {
    HIGHPASS_LOW_HZ * (HIGHPASS_HIGH_HZ / HIGHPASS_LOW_HZ).powf(value)
}

/// A track's effect settings, as the UI sends and the project stores them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct TrackFx {
    /// Room size, 0 to 1. 0 turns the reverb off.
    #[serde(default)]
    pub reverb: f32,
    /// Echo time in seconds. 0 turns the delay off.
    #[serde(default)]
    pub delay: f32,
    /// How much of each echo comes round again, 0 to 0.9.
    #[serde(default)]
    pub feedback: f32,
    /// Level of the reverb and echoes.
    #[serde(default)]
    pub wet: f32,
    /// Level of the track as it is.
    #[serde(default = "unity")]
    pub dry: f32,
    /// How far the track dips on every beat, 0 to 1. 0 turns ducking off.
    #[serde(default)]
    pub duck: f32,
    /// How long the dip takes to come back up, in beats.
    #[serde(default = "half")]
    pub duck_release: f32,
    /// The session tempo the ducking follows, filled in by the UI as it sends
    /// the mix. 0 (not known) turns ducking off.
    #[serde(default)]
    pub bpm: f32,
    /// A three-band EQ.
    #[serde(default)]
    pub eq: Equalizer,
    /// Distortion.
    #[serde(default)]
    pub drive: Drive,
    /// A compressor.
    #[serde(default)]
    pub comp: Comp,
    /// Settings that change over the track's length.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional, as = "Option<Vec<Lane>>"))]
    pub lanes: Vec<Lane>,
}

fn unity() -> f32 {
    1.0
}

fn half() -> f32 {
    0.5
}

fn finite(value: f32, low: f32, high: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        value.clamp(low, high)
    } else {
        fallback
    }
}

impl TrackFx {
    /// Keeps every setting finite and inside the range the UI offers.
    pub fn sanitized(self) -> Self {
        Self {
            reverb: finite(self.reverb, 0.0, 1.0, 0.0),
            delay: finite(self.delay, 0.0, MAX_DELAY_SECONDS, 0.0),
            feedback: finite(self.feedback, 0.0, MAX_FEEDBACK, 0.0),
            wet: finite(self.wet, 0.0, 1.5, 0.0),
            dry: finite(self.dry, 0.0, 1.5, 1.0),
            duck: finite(self.duck, 0.0, 1.0, 0.0),
            duck_release: finite(self.duck_release, MIN_DUCK_RELEASE, MAX_DUCK_RELEASE, 0.5),
            bpm: finite(self.bpm, 0.0, 400.0, 0.0),
            eq: self.eq.sanitized(),
            drive: self.drive.sanitized(),
            comp: self.comp.sanitized(),
            // One lane per setting, keeping the first, and only those that do something.
            lanes: {
                let mut seen = Vec::new();
                self.lanes
                    .into_iter()
                    .filter(|lane| {
                        let first = !seen.contains(&lane.param);
                        seen.push(lane.param);
                        first
                    })
                    .map(Lane::sanitized)
                    .filter(Lane::is_active)
                    .collect()
            },
        }
    }

    fn lane(&self, param: Param) -> Option<&Lane> {
        self.lanes.iter().find(|lane| lane.param == param)
    }

    fn has_reverb(&self) -> bool {
        self.wet > 0.0 && self.reverb > 0.0
    }

    fn has_delay(&self) -> bool {
        self.wet > 0.0 && self.delay > 0.0
    }

    fn has_duck(&self) -> bool {
        self.duck > 0.0 && self.bpm > 0.0
    }

    /// The ducking gain at `time` seconds into the session: down to `1 - duck`
    /// just after each beat, curving back up to 1 over the release.
    pub fn duck_gain(&self, time: f64) -> f32 {
        if !self.has_duck() || !time.is_finite() || time < 0.0 {
            return 1.0;
        }
        let beat = 60.0 / self.bpm as f64;
        let into = time % beat;
        let amount = if into < DUCK_ATTACK_SECONDS {
            into / DUCK_ATTACK_SECONDS
        } else {
            let release = (self.duck_release as f64 * beat).max(1e-3);
            let left = (1.0 - (into - DUCK_ATTACK_SECONDS) / release).max(0.0);
            // Squared, so it swells back up like a compressor letting go.
            left * left
        };
        1.0 - self.duck * amount as f32
    }

    /// Whether these settings change the sound at all. When they don't, the
    /// track plays exactly as it would with no effects.
    pub fn is_active(&self) -> bool {
        self.has_reverb()
            || self.has_delay()
            || self.has_duck()
            || self.dry != 1.0
            || !self.lanes.is_empty()
            || self.has_inserts()
    }

    fn has_inserts(&self) -> bool {
        self.eq.is_active() || self.drive.is_active() || self.comp.is_active()
    }

    fn comb_feedback(&self) -> f32 {
        0.7 + 0.28 * self.reverb
    }

    /// How long the effects ring on after the track's last sound, in seconds.
    pub fn tail_secs(&self) -> f64 {
        let mut tail = 0.0f64;
        if self.has_reverb() {
            // Time for the longest comb to fall 60 dB.
            let longest = *COMB_TUNING.last().unwrap() as f64 / TUNING_RATE;
            let g = self.comb_feedback() as f64;
            tail = tail.max(longest * 3.0 / -g.log10());
        }
        if self.has_delay() {
            let time = self.delay as f64;
            let repeats = if self.feedback > 0.0 {
                (0.001f64.ln() / (self.feedback as f64).ln()).max(1.0)
            } else {
                1.0
            };
            tail = tail.max(time * (repeats + 1.0));
        }
        tail.min(MAX_TAIL_SECONDS)
    }
}

struct Comb {
    buffer: Vec<f32>,
    index: usize,
    filter: f32,
}

impl Comb {
    fn new(size: usize) -> Self {
        Self {
            buffer: vec![0.0; size.max(1)],
            index: 0,
            filter: 0.0,
        }
    }

    fn process(&mut self, input: f32, feedback: f32) -> f32 {
        let out = self.buffer[self.index];
        self.filter = out * (1.0 - REVERB_DAMPING) + self.filter * REVERB_DAMPING;
        self.buffer[self.index] = input + self.filter * feedback;
        self.index = (self.index + 1) % self.buffer.len();
        out
    }

    fn clear(&mut self) {
        self.buffer.fill(0.0);
        self.filter = 0.0;
    }
}

struct Allpass {
    buffer: Vec<f32>,
    index: usize,
}

impl Allpass {
    fn new(size: usize) -> Self {
        Self {
            buffer: vec![0.0; size.max(1)],
            index: 0,
        }
    }

    fn process(&mut self, input: f32) -> f32 {
        let delayed = self.buffer[self.index];
        let out = delayed - input;
        self.buffer[self.index] = input + delayed * ALLPASS_FEEDBACK;
        self.index = (self.index + 1) % self.buffer.len();
        out
    }

    fn clear(&mut self) {
        self.buffer.fill(0.0);
    }
}

struct ReverbSide {
    combs: Vec<Comb>,
    allpasses: Vec<Allpass>,
}

impl ReverbSide {
    fn new(scale: f64, spread: usize) -> Self {
        let size = |tuning: usize| ((tuning + spread) as f64 * scale).round() as usize;
        Self {
            combs: COMB_TUNING.iter().map(|&t| Comb::new(size(t))).collect(),
            allpasses: ALLPASS_TUNING.iter().map(|&t| Allpass::new(size(t))).collect(),
        }
    }

    fn process(&mut self, input: f32, feedback: f32) -> f32 {
        let mut out = 0.0;
        for comb in &mut self.combs {
            out += comb.process(input, feedback);
        }
        for allpass in &mut self.allpasses {
            out = allpass.process(out);
        }
        out
    }

    fn clear(&mut self) {
        self.combs.iter_mut().for_each(Comb::clear);
        self.allpasses.iter_mut().for_each(Allpass::clear);
    }
}

/// The running state of one track's effects: its reverb and delay lines. It
/// carries over from one audio buffer to the next, so tails ring on smoothly.
pub struct FxState {
    rate: f64,
    reverb: [ReverbSide; 2],
    delay: [Vec<f32>; 2],
    delay_write: usize,
    delay_filter: [f32; 2],
    /// The automated low-pass and high-pass, per side.
    lowpass: [Svf; 2],
    highpass: [Svf; 2],
    /// Their current coefficients, and frames until they are next retuned.
    lowpass_f: f32,
    highpass_f: f32,
    retune_in: u32,
    /// The EQ, distortion and compressor.
    tone: ToneState,
    /// Which `Mixer` epoch these lines belong to; a seek starts a new one.
    pub epoch: u64,
}

/// A state-variable filter (Chamberlin, run twice per frame so it stays
/// stable up high), smooth to sweep. Gives its low-pass and high-pass.
#[derive(Clone, Copy, Default)]
struct Svf {
    low: f32,
    band: f32,
}

/// Butterworth-flat: no ring at the cutoff.
const SVF_DAMPING: f32 = std::f32::consts::SQRT_2;

impl Svf {
    fn process(&mut self, input: f32, f: f32) -> (f32, f32) {
        let mut high = 0.0;
        for _ in 0..2 {
            high = input - self.low - SVF_DAMPING * self.band;
            self.band += f * high;
            self.low += f * self.band;
        }
        (self.low, high)
    }
}

fn svf_coefficient(cutoff: f32, rate: f64) -> f32 {
    let rate = rate as f32;
    let cutoff = cutoff.clamp(10.0, rate * 0.24);
    2.0 * (std::f32::consts::PI * cutoff / (rate * 2.0)).sin()
}

impl FxState {
    /// Allocates every line up front, at their longest, so changing a setting
    /// never allocates inside the audio callback.
    pub fn new(rate: f64) -> Self {
        let rate = if rate.is_finite() && rate > 0.0 { rate } else { 48_000.0 };
        let scale = rate / TUNING_RATE;
        let delay_len = (MAX_DELAY_SECONDS as f64 * rate).ceil() as usize + 2;
        Self {
            rate,
            reverb: [ReverbSide::new(scale, 0), ReverbSide::new(scale, STEREO_SPREAD)],
            delay: [vec![0.0; delay_len], vec![0.0; delay_len]],
            delay_write: 0,
            delay_filter: [0.0; 2],
            lowpass: [Svf::default(); 2],
            highpass: [Svf::default(); 2],
            lowpass_f: 0.0,
            highpass_f: 0.0,
            retune_in: 0,
            tone: ToneState::new(rate),
            epoch: 0,
        }
    }

    pub fn rate(&self) -> f64 {
        self.rate
    }

    /// Silences every line, as after a jump to somewhere else in the session.
    pub fn clear(&mut self) {
        self.reverb.iter_mut().for_each(ReverbSide::clear);
        self.delay.iter_mut().for_each(|line| line.fill(0.0));
        self.delay_filter = [0.0; 2];
        self.lowpass = [Svf::default(); 2];
        self.highpass = [Svf::default(); 2];
        self.retune_in = 0;
        self.tone.clear();
    }

    /// Runs one stereo frame through the effects: the dry signal at `dry`,
    /// plus the reverb and echoes at `wet`, all ducked on the beat. `time` is
    /// where the frame sits on the session timeline, in seconds, and `local`
    /// how far into the track it is, which the automation lanes follow.
    pub fn process(&mut self, fx: &TrackFx, left: f32, right: f32, time: f64, local: f64) -> (f32, f32) {
        // Automation acts on the track before its effects, as a fader and
        // filter ahead of the sends would.
        let (left, right) = self.automate(fx, left, right, local);
        let (left, right) = if fx.has_inserts() {
            self.tone.process(&fx.eq, &fx.drive, &fx.comp, left, right)
        } else {
            (left, right)
        };

        let mut wet_left = 0.0;
        let mut wet_right = 0.0;

        // The delay line always runs, so turning it on mid-play has nothing
        // stale in it and turning it off lets nothing build up.
        let len = self.delay[0].len();
        let delay_frames = ((fx.delay as f64 * self.rate).round() as usize).clamp(1, len - 1);
        let read = (self.delay_write + len - delay_frames) % len;
        let feedback = if fx.has_delay() { fx.feedback } else { 0.0 };
        for (side, input) in [left, right].into_iter().enumerate() {
            let echo = self.delay[side][read];
            let filter = &mut self.delay_filter[side];
            *filter = echo * (1.0 - DELAY_DAMPING) + *filter * DELAY_DAMPING;
            let incoming = if fx.has_delay() { input } else { 0.0 };
            self.delay[side][self.delay_write] = incoming + *filter * feedback;
            if fx.has_delay() {
                if side == 0 {
                    wet_left += echo;
                } else {
                    wet_right += echo;
                }
            }
        }
        self.delay_write = (self.delay_write + 1) % len;

        if fx.has_reverb() {
            let input = (left + right) * REVERB_INPUT;
            let feedback = fx.comb_feedback();
            wet_left += self.reverb[0].process(input, feedback) * REVERB_OUTPUT;
            wet_right += self.reverb[1].process(input, feedback) * REVERB_OUTPUT;
        }

        let duck = fx.duck_gain(time);
        (
            (left * fx.dry + wet_left * fx.wet) * duck,
            (right * fx.dry + wet_right * fx.wet) * duck,
        )
    }

    fn automate(&mut self, fx: &TrackFx, left: f32, right: f32, local: f64) -> (f32, f32) {
        if fx.lanes.is_empty() {
            return (left, right);
        }
        let lowpass = fx.lane(Param::Lowpass);
        let highpass = fx.lane(Param::Highpass);
        if self.retune_in == 0 {
            if let Some(lane) = lowpass {
                self.lowpass_f = svf_coefficient(lowpass_hz(lane.value_at(local)), self.rate);
            }
            if let Some(lane) = highpass {
                self.highpass_f = svf_coefficient(highpass_hz(lane.value_at(local)), self.rate);
            }
            self.retune_in = FILTER_UPDATE;
        }
        self.retune_in -= 1;

        let mut sides = [left, right];
        for (side, sample) in sides.iter_mut().enumerate() {
            if lowpass.is_some() {
                *sample = self.lowpass[side].process(*sample, self.lowpass_f).0;
            }
            if highpass.is_some() {
                *sample = self.highpass[side].process(*sample, self.highpass_f).1;
            }
        }
        let volume = fx.lane(Param::Volume).map(|lane| lane.value_at(local)).unwrap_or(1.0);
        (sides[0] * volume, sides[1] * volume)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 48_000.0;

    fn fx(reverb: f32, delay: f32, feedback: f32, wet: f32, dry: f32) -> TrackFx {
        TrackFx {
            reverb,
            delay,
            feedback,
            wet,
            dry,
            duck: 0.0,
            duck_release: 0.5,
            bpm: 0.0,
            eq: Default::default(),
            drive: Default::default(),
            comp: Default::default(),
            lanes: Vec::new(),
        }
    }

    /// Feeds one click, then `frames` of silence, returning the left output.
    fn impulse(fx: &TrackFx, frames: usize) -> Vec<f32> {
        let mut state = FxState::new(RATE);
        (0..frames)
            .map(|i| {
                let x = if i == 0 { 1.0 } else { 0.0 };
                state.process(fx, x, x, i as f64 / RATE, i as f64 / RATE).0
            })
            .collect()
    }

    #[test]
    fn dry_only_passes_the_signal_through() {
        let out = impulse(&fx(0.0, 0.0, 0.0, 0.0, 0.5), 1000);
        assert_eq!(out[0], 0.5);
        assert!(out[1..].iter().all(|s| *s == 0.0));
        assert!(!fx(0.0, 0.0, 0.0, 0.0, 1.0).is_active());
        assert!(!fx(0.8, 0.3, 0.5, 0.0, 1.0).is_active(), "no wet, nothing changes");
    }

    #[test]
    fn delay_echoes_at_its_time_and_repeats_quieter() {
        let out = impulse(&fx(0.0, 0.25, 0.5, 1.0, 0.0), 40_000);
        let at = (0.25 * RATE) as usize;
        assert!(out[at].abs() > 0.9, "first echo at 250 ms: {}", out[at]);
        assert!(out[1..at].iter().all(|s| *s == 0.0), "nothing before the echo");
        let second = out[2 * at..2 * at + 4].iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(second > 0.1 && second < out[at].abs(), "second echo {second}");
    }

    #[test]
    fn reverb_rings_on_and_dies_away() {
        let out = impulse(&fx(0.5, 0.0, 0.0, 1.0, 0.0), (RATE * 4.0) as usize);
        let energy = |range: std::ops::Range<usize>| out[range].iter().map(|s| s * s).sum::<f32>();
        let early = energy(2_000..12_000);
        let late = energy(150_000..160_000);
        assert!(early > 1e-4, "the reverb should be heard: {early}");
        assert!(late < early * 1e-3, "and fade: {late} vs {early}");
    }

    #[test]
    fn clearing_silences_the_tail() {
        let settings = fx(0.9, 0.3, 0.6, 1.0, 1.0);
        let mut state = FxState::new(RATE);
        for i in 0..5_000 {
            let x = if i == 0 { 1.0 } else { 0.0 };
            state.process(&settings, x, x, 0.0, 0.0);
        }
        state.clear();
        for _ in 0..(RATE as usize) {
            assert_eq!(state.process(&settings, 0.0, 0.0, 0.0, 0.0), (0.0, 0.0));
        }
    }

    #[test]
    fn tails_grow_with_the_settings_and_are_bounded() {
        assert_eq!(fx(0.0, 0.0, 0.0, 1.0, 1.0).tail_secs(), 0.0);
        assert!(fx(0.9, 0.0, 0.0, 1.0, 1.0).tail_secs() > fx(0.3, 0.0, 0.0, 1.0, 1.0).tail_secs());
        assert!(fx(0.0, 0.5, 0.8, 1.0, 1.0).tail_secs() > fx(0.0, 0.5, 0.2, 1.0, 1.0).tail_secs());
        assert!(fx(1.0, 2.0, 0.9, 1.0, 1.0).tail_secs() <= MAX_TAIL_SECONDS);
    }

    #[test]
    fn nonsense_is_tamed() {
        let wild = fx(f32::NAN, 99.0, 5.0, -1.0, f32::INFINITY).sanitized();
        assert_eq!(wild, fx(0.0, MAX_DELAY_SECONDS, MAX_FEEDBACK, 0.0, 1.0));
        let wild = TrackFx { duck: 3.0, duck_release: f32::NAN, bpm: -5.0, ..fx(0.0, 0.0, 0.0, 0.0, 1.0) }.sanitized();
        assert_eq!((wild.duck, wild.duck_release, wild.bpm), (1.0, 0.5, 0.0));
    }

    fn ducked(duck: f32, release: f32, bpm: f32) -> TrackFx {
        TrackFx { duck, duck_release: release, bpm, ..fx(0.0, 0.0, 0.0, 0.0, 1.0) }
    }

    #[test]
    fn ducking_dips_on_every_beat_and_swells_back() {
        // 120 BPM: a beat every half second.
        let pump = ducked(0.8, 0.5, 120.0);
        assert!(pump.is_active());
        for beat in 0..4 {
            let at = beat as f64 * 0.5;
            assert!(pump.duck_gain(at) > 0.99, "starts from full level on beat {beat}");
            let low = pump.duck_gain(at + DUCK_ATTACK_SECONDS);
            assert!((low - 0.2).abs() < 1e-3, "dips to 1 - depth: {low}");
            // Half a beat of release: back to full by a quarter second in.
            assert!(pump.duck_gain(at + 0.26) > 0.999);
            let mid = pump.duck_gain(at + 0.1);
            assert!(mid > low && mid < 1.0, "swelling back up: {mid}");
        }
    }

    #[test]
    fn ducking_needs_a_depth_and_a_tempo() {
        assert!(!ducked(0.0, 0.5, 120.0).is_active());
        assert!(!ducked(0.8, 0.5, 0.0).is_active());
        assert_eq!(ducked(0.8, 0.5, 0.0).duck_gain(0.01), 1.0);
    }

    #[test]
    fn ducking_applies_to_the_effects_too() {
        let pump = ducked(1.0, 0.5, 120.0);
        let mut state = FxState::new(RATE);
        let (l, r) = state.process(&pump, 1.0, 1.0, DUCK_ATTACK_SECONDS, 0.0);
        assert!(l.abs() < 1e-6 && r.abs() < 1e-6, "fully ducked just after the beat");
        let (l, _) = state.process(&pump, 1.0, 1.0, 0.3, 0.0);
        assert!((l - 1.0).abs() < 1e-6, "full level once released");
    }

    fn lane(param: Param, points: &[(f32, f32)]) -> Lane {
        Lane { param, points: points.iter().map(|&(time, value)| Point { time, value }).collect() }
    }

    fn automated(lanes: Vec<Lane>) -> TrackFx {
        TrackFx { lanes, ..fx(0.0, 0.0, 0.0, 0.0, 1.0) }.sanitized()
    }

    #[test]
    fn lanes_hold_at_their_ends_and_slope_between_points() {
        let fade = lane(Param::Volume, &[(1.0, 1.0), (3.0, 0.0)]);
        assert_eq!(fade.value_at(0.0), 1.0);
        assert!((fade.value_at(2.0) - 0.5).abs() < 1e-6);
        assert_eq!(fade.value_at(9.0), 0.0);
        assert_eq!(lane(Param::Highpass, &[]).value_at(1.0), 0.0);
    }

    #[test]
    fn a_volume_lane_fades_the_track() {
        let fade = automated(vec![lane(Param::Volume, &[(0.0, 1.0), (1.0, 0.0)])]);
        assert!(fade.is_active());
        let mut state = FxState::new(RATE);
        assert!((state.process(&fade, 1.0, 1.0, 0.0, 0.0).0 - 1.0).abs() < 1e-6);
        assert!((state.process(&fade, 1.0, 1.0, 0.0, 0.75).0 - 0.25).abs() < 1e-6);
        assert_eq!(state.process(&fade, 1.0, 1.0, 0.0, 2.0).0, 0.0);
    }

    /// The level a filter lets through of a sine at `hz`.
    fn passes(fx: &TrackFx, hz: f32) -> f32 {
        let mut state = FxState::new(RATE);
        let mut peak = 0.0f32;
        for i in 0..(RATE as usize / 2) {
            let x = (std::f32::consts::TAU * hz * i as f32 / RATE as f32).sin();
            let (l, _) = state.process(fx, x, x, 0.0, i as f64 / RATE);
            if i > RATE as usize / 4 {
                peak = peak.max(l.abs());
            }
        }
        peak
    }

    #[test]
    fn a_closed_lowpass_takes_the_highs_and_an_open_one_does_not() {
        let dark = automated(vec![lane(Param::Lowpass, &[(0.0, 0.3)])]);
        assert!(passes(&dark, 5_000.0) < 0.05);
        assert!(passes(&dark, 80.0) > 0.8);
        let open = automated(vec![lane(Param::Lowpass, &[(0.0, 1.0)])]);
        assert!(!open.is_active(), "an open filter changes nothing, so it is dropped");
    }

    #[test]
    fn a_highpass_thins_out_the_lows() {
        let thin = automated(vec![lane(Param::Highpass, &[(0.0, 0.6)])]);
        assert!(passes(&thin, 60.0) < 0.1);
        assert!(passes(&thin, 6_000.0) > 0.8);
    }

    #[test]
    fn inserts_shape_the_track_before_the_effects() {
        use super::super::tone::DriveMode;
        let crushed = TrackFx {
            drive: Drive { amount: 1.0, mode: DriveMode::Hard, mix: 1.0 },
            ..fx(0.0, 0.0, 0.0, 0.0, 1.0)
        }
        .sanitized();
        assert!(crushed.is_active());
        let mut state = FxState::new(RATE);
        let (l, _) = state.process(&crushed, 0.9, 0.9, 0.0, 0.0);
        assert!(l < 0.9 && l > 0.0, "clipped and trimmed: {l}");
        let flat = TrackFx { eq: Equalizer::default(), ..fx(0.0, 0.0, 0.0, 0.0, 1.0) };
        assert!(!flat.is_active(), "a flat EQ changes nothing");
    }

    #[test]
    fn old_settings_load_with_the_inserts_off() {
        let old: TrackFx = serde_json::from_str(r#"{"reverb":0.3,"delay":0,"feedback":0.3,"wet":0.3,"dry":1}"#).unwrap();
        assert_eq!((old.eq, old.drive, old.comp), (Equalizer::default(), Drive::default(), Comp::default()));
    }

    #[test]
    fn lanes_are_tidied() {
        let messy = automated(vec![
            lane(Param::Volume, &[(2.0, 5.0), (f32::NAN, 0.5), (-1.0, 0.2)]),
            lane(Param::Volume, &[(0.0, 0.0)]),
        ]);
        assert_eq!(messy.lanes.len(), 1, "one lane per setting");
        let points = &messy.lanes[0].points;
        assert_eq!(points.len(), 2);
        assert_eq!((points[0].time, points[0].value), (0.0, 0.2));
        assert_eq!((points[1].time, points[1].value), (2.0, 1.0));
    }
}
