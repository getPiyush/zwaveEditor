//! Loudness metering after ITU-R BS.1770 and EBU R128: momentary (400 ms),
//! short-term (3 s) and integrated loudness in LUFS, loudness range (LRA) in
//! LU, and sample and true peak (4x oversampled) in dBFS / dBTP.
//!
//! The meter runs both in the audio callback, on what is actually heard, and
//! offline over a rendered mix. Everything it needs is allocated up front, so
//! feeding it frames never allocates: the gated measurements are kept as
//! histograms of block loudness rather than lists that grow.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

use serde::Serialize;

use super::master::{Limiter, MasterBus};
use super::progress::Progress;

/// Loudness is measured in 100 ms steps.
const BLOCK_SECONDS: f64 = 0.1;
/// Momentary loudness spans 4 steps, short-term 30.
const MOMENTARY_BLOCKS: usize = 4;
const SHORT_TERM_BLOCKS: usize = 30;

/// Anything quieter than this is silence: below the absolute gate.
pub const ABSOLUTE_GATE: f32 = -70.0;
/// Integrated loudness ignores blocks this far below the ungated average...
const RELATIVE_GATE: f32 = -10.0;
/// ...and loudness range ignores short-term values this far below theirs.
const RANGE_GATE: f32 = -20.0;

/// The histograms cover -70 to +10 LUFS in hundredths of a dB.
const HISTOGRAM_FLOOR: f32 = ABSOLUTE_GATE;
const HISTOGRAM_STEP: f32 = 0.01;
const HISTOGRAM_BINS: usize = 8_000;

/// Taps per phase of the true-peak interpolator, and the oversampling factor.
const TRUE_PEAK_TAPS: usize = 12;
const OVERSAMPLE: usize = 4;

/// The loudest gain `match_gain` will suggest: +12 dB, the master bus's limit.
const MAX_MATCH_GAIN: f32 = 4.0;

/// What the meter reads. A level is `None` when there is nothing to measure
/// (silence, or not enough audio yet).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct LoudnessReading {
    /// Over the last 400 ms, in LUFS.
    pub momentary: Option<f32>,
    /// Over the last 3 s, in LUFS.
    pub short_term: Option<f32>,
    /// Over everything measured, gated, in LUFS.
    pub integrated: Option<f32>,
    /// Loudness range: how far the quiet and loud parts lie apart, in LU.
    pub range: Option<f32>,
    /// The loudest sample, in dBFS.
    pub sample_peak: Option<f32>,
    /// The loudest point between samples too, in dBTP.
    pub true_peak: Option<f32>,
    /// The loudest sample in the last 100 ms, in dBFS: what a level bar shows.
    pub level: Option<f32>,
    /// Samples over full scale, which clip when written or played.
    pub clips: u32,
    /// How much audio the integrated reading covers.
    pub seconds: f64,
}

/// A whole mix, measured offline.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct LoudnessReport {
    pub reading: LoudnessReading,
    /// Short-term loudness every `curve_step` seconds, for a graph.
    pub curve: Vec<Option<f32>>,
    pub curve_step: f64,
    /// The master gain that brings the mix to a target, when one was asked for.
    pub matched: Option<GainMatch>,
}

/// The master gain that reaches a target loudness, and what it measures at.
#[derive(Debug, Clone, Copy, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct GainMatch {
    pub target: f32,
    pub gain: f32,
    pub reading: LoudnessReading,
    /// False when even the loudest gain allowed falls short of the target.
    pub reached: bool,
}

/// The K-weighting curve: a high shelf for the head's effect, then a
/// high-pass, both from BS.1770 and recomputed for any sample rate.
#[derive(Debug, Clone, Copy)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}

impl Biquad {
    fn run(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }

    fn clear(&mut self) {
        self.z = [0.0; 2];
    }
}

fn k_weighting(rate: f64) -> [Biquad; 2] {
    let shelf = {
        let f0 = 1681.974450955533;
        let gain_db = 3.999843853973347;
        let q = 0.7071752369554196;
        let k = (std::f64::consts::PI * f0 / rate).tan();
        let vh = 10f64.powf(gain_db / 20.0);
        let vb = vh.powf(0.4996667741545416);
        let a0 = 1.0 + k / q + k * k;
        Biquad {
            b: [
                (vh + vb * k / q + k * k) / a0,
                2.0 * (k * k - vh) / a0,
                (vh - vb * k / q + k * k) / a0,
            ],
            a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
            z: [0.0; 2],
        }
    };
    let high_pass = {
        let f0 = 38.13547087602444;
        let q = 0.5003270373238773;
        let k = (std::f64::consts::PI * f0 / rate).tan();
        let a0 = 1.0 + k / q + k * k;
        Biquad {
            b: [1.0, -2.0, 1.0],
            a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
            z: [0.0; 2],
        }
    };
    [shelf, high_pass]
}

/// Windowed-sinc coefficients for the three points between each pair of
/// samples (a quarter, a half and three quarters of the way).
fn true_peak_coefficients() -> [[f32; TRUE_PEAK_TAPS]; OVERSAMPLE - 1] {
    let centre = (TRUE_PEAK_TAPS / 2) as f64;
    let half_width = centre + 0.5;
    let mut phases = [[0.0f32; TRUE_PEAK_TAPS]; OVERSAMPLE - 1];
    for (p, phase) in phases.iter_mut().enumerate() {
        let offset = (p + 1) as f64 / OVERSAMPLE as f64;
        let mut taps = [0.0f64; TRUE_PEAK_TAPS];
        for (k, tap) in taps.iter_mut().enumerate() {
            // How far tap k's sample lies from the point being found.
            let d = centre - k as f64 - offset;
            let x = std::f64::consts::PI * d;
            let sinc = if d.abs() < 1e-9 { 1.0 } else { x.sin() / x };
            let window = 0.5 * (1.0 + (std::f64::consts::PI * d / half_width).cos());
            *tap = sinc * window;
        }
        let sum: f64 = taps.iter().sum();
        for (out, tap) in phase.iter_mut().zip(taps) {
            *out = (tap / sum) as f32;
        }
    }
    phases
}

/// Block loudness counted in hundredths of a dB, with the energy of each
/// bin kept exactly so averages over it are exact too.
struct Histogram {
    counts: Vec<u32>,
    energy: Vec<f64>,
}

impl Histogram {
    fn new() -> Self {
        Self {
            counts: vec![0; HISTOGRAM_BINS],
            energy: vec![0.0; HISTOGRAM_BINS],
        }
    }

    fn clear(&mut self) {
        self.counts.fill(0);
        self.energy.fill(0.0);
    }

    fn bin(lufs: f32) -> usize {
        (((lufs - HISTOGRAM_FLOOR) / HISTOGRAM_STEP) as usize).min(HISTOGRAM_BINS - 1)
    }

    fn centre(bin: usize) -> f32 {
        HISTOGRAM_FLOOR + (bin as f32 + 0.5) * HISTOGRAM_STEP
    }

    fn add(&mut self, energy: f64) {
        let lufs = loudness(energy);
        if lufs <= ABSOLUTE_GATE {
            return;
        }
        let bin = Self::bin(lufs);
        self.counts[bin] += 1;
        self.energy[bin] += energy;
    }

    /// Mean energy and count of the blocks from `bin` up.
    fn mean_from(&self, bin: usize) -> Option<(f64, u64)> {
        let mut total = 0.0;
        let mut count = 0u64;
        for i in bin..HISTOGRAM_BINS {
            total += self.energy[i];
            count += self.counts[i] as u64;
        }
        (count > 0).then(|| (total / count as f64, count))
    }

    /// The gated average, as integrated loudness is.
    fn gated(&self, relative: f32) -> Option<(f32, usize)> {
        let (ungated, _) = self.mean_from(0)?;
        let gate = loudness(ungated) + relative;
        let from = if gate <= HISTOGRAM_FLOOR { 0 } else { Self::bin(gate) };
        let (mean, _) = self.mean_from(from)?;
        Some((loudness(mean), from))
    }

    /// The loudness below which `fraction` of the blocks from `from` up lie.
    fn percentile(&self, from: usize, fraction: f64) -> Option<f32> {
        let total: u64 = self.counts[from..].iter().map(|&c| c as u64).sum();
        if total == 0 {
            return None;
        }
        let wanted = ((total - 1) as f64 * fraction).round() as u64;
        let mut seen = 0u64;
        for i in from..HISTOGRAM_BINS {
            seen += self.counts[i] as u64;
            if seen > wanted {
                return Some(Self::centre(i));
            }
        }
        None
    }
}

/// Mean-square energy to LUFS.
fn loudness(energy: f64) -> f32 {
    if energy <= 0.0 {
        f32::NEG_INFINITY
    } else {
        (-0.691 + 10.0 * energy.log10()) as f32
    }
}

fn audible(lufs: f32) -> Option<f32> {
    (lufs > ABSOLUTE_GATE).then_some(lufs)
}

fn decibels(amplitude: f32) -> Option<f32> {
    (amplitude > 1e-5).then(|| 20.0 * amplitude.log10())
}

/// A stereo loudness meter.
pub struct LoudnessMeter {
    filters: [[Biquad; 2]; 2],
    true_peak_coefficients: [[f32; TRUE_PEAK_TAPS]; OVERSAMPLE - 1],
    history: [[f32; TRUE_PEAK_TAPS]; 2],
    /// Whether to look between samples; offline gain matching skips it.
    pub with_true_peak: bool,
    /// Whether finished blocks count towards integrated loudness and range.
    /// The live meter turns it off while stopped, so the bars still fall.
    pub gating: bool,
    block_frames: usize,
    block_pos: usize,
    block_energy: f64,
    block_peak: f32,
    /// Energy of the last 30 blocks, a ring indexed by `blocks_done`.
    blocks: [f64; SHORT_TERM_BLOCKS],
    blocks_done: u64,
    /// Blocks in a row with nothing in them, so a stopped meter can rest.
    quiet_blocks: usize,
    momentary_blocks: Histogram,
    short_term_values: Histogram,
    sample_peak: f32,
    true_peak: f32,
    level: f32,
    clips: u32,
    gated_frames: u64,
    rate: f64,
}

impl LoudnessMeter {
    pub fn new(rate: f64) -> Self {
        let rate = rate.max(1_000.0);
        let filters = k_weighting(rate);
        Self {
            filters: [filters, filters],
            true_peak_coefficients: true_peak_coefficients(),
            history: [[0.0; TRUE_PEAK_TAPS]; 2],
            with_true_peak: true,
            gating: true,
            block_frames: ((rate * BLOCK_SECONDS).round() as usize).max(1),
            block_pos: 0,
            block_energy: 0.0,
            block_peak: 0.0,
            blocks: [0.0; SHORT_TERM_BLOCKS],
            blocks_done: 0,
            quiet_blocks: 0,
            momentary_blocks: Histogram::new(),
            short_term_values: Histogram::new(),
            sample_peak: 0.0,
            true_peak: 0.0,
            level: 0.0,
            clips: 0,
            gated_frames: 0,
            rate,
        }
    }

    pub fn rate(&self) -> f64 {
        self.rate
    }

    /// Starts over, without reallocating.
    pub fn reset(&mut self) {
        for channel in self.filters.iter_mut() {
            for filter in channel.iter_mut() {
                filter.clear();
            }
        }
        self.history = [[0.0; TRUE_PEAK_TAPS]; 2];
        self.block_pos = 0;
        self.block_energy = 0.0;
        self.block_peak = 0.0;
        self.blocks = [0.0; SHORT_TERM_BLOCKS];
        self.blocks_done = 0;
        self.quiet_blocks = 0;
        self.momentary_blocks.clear();
        self.short_term_values.clear();
        self.sample_peak = 0.0;
        self.true_peak = 0.0;
        self.level = 0.0;
        self.clips = 0;
        self.gated_frames = 0;
    }

    /// Feeds one stereo frame. Returns true when it finished a 100 ms block,
    /// which is when the readings move.
    pub fn push(&mut self, left: f32, right: f32) -> bool {
        let mut energy = 0.0;
        for (channel, value) in [left, right].into_iter().enumerate() {
            let [shelf, high_pass] = &mut self.filters[channel];
            let weighted = high_pass.run(shelf.run(value as f64));
            energy += weighted * weighted;

            let magnitude = value.abs();
            if magnitude > 1.0 {
                self.clips = self.clips.saturating_add(1);
            }
            self.block_peak = self.block_peak.max(magnitude);
            if self.gating {
                self.sample_peak = self.sample_peak.max(magnitude);
                if self.with_true_peak {
                    let history = &mut self.history[channel];
                    history.copy_within(0..TRUE_PEAK_TAPS - 1, 1);
                    history[0] = value;
                    let mut peak = magnitude;
                    for phase in &self.true_peak_coefficients {
                        let between: f32 = phase.iter().zip(history.iter()).map(|(c, x)| c * x).sum();
                        peak = peak.max(between.abs());
                    }
                    self.true_peak = self.true_peak.max(peak);
                }
            }
        }
        self.block_energy += energy;
        if self.gating {
            self.gated_frames += 1;
        }

        self.block_pos += 1;
        if self.block_pos < self.block_frames {
            return false;
        }
        self.finish_block();
        true
    }

    /// Feeds `frames` of silence, as a stopped transport does. Once the
    /// meter has fallen silent this costs nothing.
    pub fn push_silence(&mut self, frames: usize) -> bool {
        if self.quiet_blocks >= SHORT_TERM_BLOCKS && self.block_energy == 0.0 {
            self.level = 0.0;
            return false;
        }
        let mut finished = false;
        for _ in 0..frames {
            finished |= self.push(0.0, 0.0);
        }
        finished
    }

    fn finish_block(&mut self) {
        let energy = self.block_energy / self.block_frames as f64;
        let slot = (self.blocks_done % SHORT_TERM_BLOCKS as u64) as usize;
        self.blocks[slot] = energy;
        self.blocks_done += 1;
        self.quiet_blocks = if energy < 1e-12 { self.quiet_blocks + 1 } else { 0 };
        self.level = self.block_peak;
        self.block_peak = 0.0;
        self.block_pos = 0;
        self.block_energy = 0.0;

        if self.gating {
            if self.blocks_done >= MOMENTARY_BLOCKS as u64 {
                self.momentary_blocks.add(self.recent_energy(MOMENTARY_BLOCKS));
            }
            if self.blocks_done >= SHORT_TERM_BLOCKS as u64 {
                self.short_term_values.add(self.recent_energy(SHORT_TERM_BLOCKS));
            }
        }
    }

    /// Mean energy of the last `count` blocks, or of as many as there are.
    fn recent_energy(&self, count: usize) -> f64 {
        let available = (self.blocks_done as usize).min(count);
        if available == 0 {
            return 0.0;
        }
        let mut total = 0.0;
        for back in 1..=available {
            let slot = ((self.blocks_done - back as u64) % SHORT_TERM_BLOCKS as u64) as usize;
            total += self.blocks[slot];
        }
        total / available as f64
    }

    pub fn short_term(&self) -> Option<f32> {
        audible(loudness(self.recent_energy(SHORT_TERM_BLOCKS)))
    }

    pub fn integrated(&self) -> Option<f32> {
        self.momentary_blocks
            .gated(RELATIVE_GATE)
            .and_then(|(lufs, _)| audible(lufs))
    }

    /// Loudness range per EBU Tech 3342: the spread between the 10th and
    /// 95th percentiles of the gated short-term values.
    pub fn range(&self) -> Option<f32> {
        let (_, from) = self.short_term_values.gated(RANGE_GATE)?;
        let low = self.short_term_values.percentile(from, 0.10)?;
        let high = self.short_term_values.percentile(from, 0.95)?;
        Some((high - low).max(0.0))
    }

    pub fn reading(&self) -> LoudnessReading {
        LoudnessReading {
            momentary: audible(loudness(self.recent_energy(MOMENTARY_BLOCKS))),
            short_term: self.short_term(),
            integrated: self.integrated(),
            range: self.range(),
            sample_peak: decibels(self.sample_peak),
            true_peak: if self.with_true_peak { decibels(self.true_peak) } else { None },
            level: decibels(self.level),
            clips: self.clips,
            seconds: self.gated_frames as f64 / self.rate,
        }
    }
}

/// Measures a whole stereo mix as it would be written: through `master`, then
/// clipped to full scale (clipped samples still count as clips).
pub fn measure_mix(
    left: &[f32],
    right: &[f32],
    rate: u32,
    master: MasterBus,
    curve_step: Option<f64>,
    with_true_peak: bool,
    progress: &Progress,
) -> Result<(LoudnessReading, Vec<Option<f32>>), String> {
    let master = master.sanitized();
    let mut meter = LoudnessMeter::new(rate as f64);
    meter.with_true_peak = with_true_peak;
    let mut limiter = Limiter::new(rate as f64);
    let mut curve = Vec::new();
    let every = curve_step.map(|step| ((step / BLOCK_SECONDS).round() as u64).max(1));
    let frames = left.len().min(right.len());
    for i in 0..frames {
        if i % 65_536 == 0 {
            progress.tick(i, frames)?;
        }
        let (l, r) = master.apply(left[i], right[i], &mut limiter);
        if meter.push(l, r) {
            if let Some(every) = every {
                if meter.blocks_done % every == 0 {
                    curve.push(meter.short_term());
                }
            }
        }
    }
    Ok((meter.reading(), curve))
}

/// Finds the master gain that brings a mix to `target` LUFS integrated,
/// keeping the master's limiter as it is. With the limiter on, turning up
/// gains less than it adds, so this homes in over a few measurements.
pub fn match_gain(
    left: &[f32],
    right: &[f32],
    rate: u32,
    master: MasterBus,
    target: f32,
    progress: &Progress,
) -> Result<Option<GainMatch>, String> {
    const PASSES: usize = 8;
    let max_db = 20.0 * MAX_MATCH_GAIN.log10();
    let min_db = -40.0;
    let measure = |gain_db: f32, pass: usize| -> Result<Option<f32>, String> {
        let bus = MasterBus { gain: 10f32.powf(gain_db / 20.0), ..master };
        let part = progress.part(pass as f32 / PASSES as f32, (pass + 1) as f32 / PASSES as f32);
        Ok(measure_mix(left, right, rate, bus, None, false, &part)?.0.integrated)
    };

    let mut gain_db = (20.0 * master.sanitized().gain.max(1e-4).log10()).clamp(min_db, max_db);
    let Some(mut level) = measure(gain_db, 0)? else {
        return Ok(None);
    };
    let mut previous: Option<(f32, f32)> = None;
    for pass in 1..PASSES {
        if (level - target).abs() < 0.05 {
            break;
        }
        // Turning up 1 dB adds at most 1 dB, and less once the limiter works.
        let slope = match previous {
            Some((g, l)) if (gain_db - g).abs() > 1e-3 => ((level - l) / (gain_db - g)).clamp(0.05, 1.0),
            _ => 1.0,
        };
        let next = (gain_db + (target - level) / slope).clamp(min_db, max_db);
        if (next - gain_db).abs() < 1e-3 {
            break;
        }
        previous = Some((gain_db, level));
        gain_db = next;
        level = match measure(gain_db, pass)? {
            Some(level) => level,
            None => break,
        };
    }

    let gain = 10f32.powf(gain_db / 20.0);
    let (reading, _) = measure_mix(
        left,
        right,
        rate,
        MasterBus { gain, ..master },
        None,
        true,
        &Progress::none(),
    )?;
    Ok(Some(GainMatch {
        target,
        gain,
        reading,
        reached: reading.integrated.map(|l| (l - target).abs() <= 0.3).unwrap_or(false),
    }))
}

/// Readings handed from the audio callback to whoever asks, without locks.
#[derive(Default)]
pub struct MeterShared {
    values: [AtomicU32; 7],
    /// Which of `values` hold a reading; the rest are `None`.
    present: AtomicU32,
    clips: AtomicU32,
    seconds_bits: AtomicU64,
    resets: AtomicU64,
}

impl MeterShared {
    fn publish(&self, reading: &LoudnessReading) {
        let values = [
            reading.momentary,
            reading.short_term,
            reading.integrated,
            reading.range,
            reading.sample_peak,
            reading.true_peak,
            reading.level,
        ];
        let mut present = 0;
        for (i, value) in values.into_iter().enumerate() {
            if let Some(value) = value {
                present |= 1 << i;
                self.values[i].store(value.to_bits(), Ordering::Relaxed);
            }
        }
        self.present.store(present, Ordering::Relaxed);
        self.clips.store(reading.clips, Ordering::Relaxed);
        self.seconds_bits.store(reading.seconds.to_bits(), Ordering::Relaxed);
    }

    pub fn reading(&self) -> LoudnessReading {
        let present = self.present.load(Ordering::Relaxed);
        let value = |i: usize| {
            (present & (1 << i) != 0).then(|| f32::from_bits(self.values[i].load(Ordering::Relaxed)))
        };
        LoudnessReading {
            momentary: value(0),
            short_term: value(1),
            integrated: value(2),
            range: value(3),
            sample_peak: value(4),
            true_peak: value(5),
            level: value(6),
            clips: self.clips.load(Ordering::Relaxed),
            seconds: f64::from_bits(self.seconds_bits.load(Ordering::Relaxed)),
        }
    }

    /// Asks the audio thread to start measuring afresh.
    pub fn reset(&self) {
        self.resets.fetch_add(1, Ordering::Relaxed);
    }
}

/// The meter as the audio callback owns it.
pub struct LiveMeter {
    meter: LoudnessMeter,
    resets_seen: u64,
}

impl LiveMeter {
    pub fn new(rate: f64) -> Self {
        Self { meter: LoudnessMeter::new(rate), resets_seen: 0 }
    }

    /// Call once per buffer, before its frames: picks up resets and whether
    /// what follows counts towards the integrated reading.
    pub fn begin(&mut self, shared: &MeterShared, rate: f64, gating: bool) {
        if (self.meter.rate() - rate).abs() > 0.5 {
            self.meter = LoudnessMeter::new(rate);
        }
        let resets = shared.resets.load(Ordering::Relaxed);
        if resets != self.resets_seen {
            self.resets_seen = resets;
            self.meter.reset();
            shared.publish(&self.meter.reading());
        }
        self.meter.gating = gating;
    }

    #[inline]
    pub fn push(&mut self, shared: &MeterShared, left: f32, right: f32) {
        if self.meter.push(left, right) {
            shared.publish(&self.meter.reading());
        }
    }

    pub fn push_silence(&mut self, shared: &MeterShared, frames: usize) {
        let was_level = self.meter.level;
        if self.meter.push_silence(frames) || was_level != self.meter.level {
            shared.publish(&self.meter.reading());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    fn sine(hz: f64, amplitude: f32, seconds: f64, phase: f64) -> Vec<f32> {
        let frames = (seconds * RATE as f64) as usize;
        (0..frames)
            .map(|i| amplitude * (std::f64::consts::TAU * hz * i as f64 / RATE as f64 + phase).sin() as f32)
            .collect()
    }

    fn measure(left: &[f32], right: &[f32]) -> LoudnessReading {
        measure_mix(left, right, RATE, MasterBus::default(), None, true, &Progress::none())
            .unwrap()
            .0
    }

    #[test]
    fn a_full_scale_1k_sine_in_both_channels_reads_about_zero_lufs() {
        // EBU Tech 3341: a 0 dBFS 1 kHz sine in one channel reads -3.01 LUFS,
        // so in both it reads +0.0 (give or take the K-curve at 1 kHz).
        let tone = sine(1_000.0, 1.0, 5.0, 0.0);
        let reading = measure(&tone, &tone);
        let integrated = reading.integrated.unwrap();
        assert!((integrated - 0.0).abs() < 0.1, "integrated {integrated}");
        assert!((reading.short_term.unwrap() - integrated).abs() < 0.05);
        assert!((reading.momentary.unwrap() - integrated).abs() < 0.05);
        assert!(reading.sample_peak.unwrap().abs() < 0.01);

        let quieter = sine(1_000.0, 0.1, 5.0, 0.0);
        let silent = vec![0.0; quieter.len()];
        let one_side = measure(&quieter, &silent).integrated.unwrap();
        assert!((one_side - (-23.01)).abs() < 0.1, "one channel at -20 dBFS: {one_side}");
    }

    #[test]
    fn integrated_loudness_ignores_silence_and_quiet_stretches() {
        // -20 dBFS, then -40, then -20, 10 s each, in both channels: the -40
        // stretch falls under the relative gate (about -31.7 LUFS here).
        let mut tone = sine(1_000.0, 0.1, 10.0, 0.0);
        tone.extend(sine(1_000.0, 0.01, 10.0, 0.0));
        tone.extend(sine(1_000.0, 0.1, 10.0, 0.0));
        let reading = measure(&tone, &tone);
        let integrated = reading.integrated.unwrap();
        assert!((integrated - (-20.0)).abs() < 0.15, "integrated {integrated}");

        // Silence between doesn't pull the reading down at all.
        let mut gappy = sine(1_000.0, 0.1, 5.0, 0.0);
        gappy.extend(vec![0.0; RATE as usize * 10]);
        gappy.extend(sine(1_000.0, 0.1, 5.0, 0.0));
        let with_gap = measure(&gappy, &gappy).integrated.unwrap();
        assert!((with_gap - (-20.0)).abs() < 0.15, "with a gap {with_gap}");

        assert_eq!(measure(&[0.0; 48_000], &[0.0; 48_000]).integrated, None);
    }

    #[test]
    fn loudness_range_is_the_spread_of_loud_and_quiet_parts() {
        // EBU Tech 3342: -20 dBFS then -30 dBFS, 20 s each, reads 10 LU.
        let mut tone = sine(1_000.0, 0.1, 20.0, 0.0);
        tone.extend(sine(1_000.0, 0.0316, 20.0, 0.0));
        let range = measure(&tone, &tone).range.unwrap();
        assert!((range - 10.0).abs() < 0.5, "range {range}");

        let steady = sine(1_000.0, 0.1, 20.0, 0.0);
        assert!(measure(&steady, &steady).range.unwrap() < 0.2);
    }

    #[test]
    fn true_peak_finds_the_peak_between_samples() {
        // A quarter-rate sine at 45°: every sample sits at 0.707, but the
        // waveform between them reaches 1.0.
        let tone = sine(RATE as f64 / 4.0, 1.0, 1.0, std::f64::consts::FRAC_PI_4);
        let reading = measure(&tone, &tone);
        let sample = reading.sample_peak.unwrap();
        let true_peak = reading.true_peak.unwrap();
        assert!((sample - (-3.01)).abs() < 0.05, "sample peak {sample}");
        assert!(true_peak.abs() < 0.5, "true peak {true_peak}");

        // A low tone's true peak is its sample peak.
        let low = sine(100.0, 0.5, 1.0, 0.0);
        let reading = measure(&low, &low);
        assert!((reading.true_peak.unwrap() - reading.sample_peak.unwrap()).abs() < 0.05);
    }

    #[test]
    fn overs_are_counted_as_clips() {
        let tone = sine(100.0, 1.5, 1.0, 0.0);
        assert!(measure(&tone, &tone).clips > 1_000);
        let fine = sine(100.0, 0.9, 1.0, 0.0);
        assert_eq!(measure(&fine, &fine).clips, 0);
        // The limiter holds them back.
        let limited = measure_mix(
            &tone,
            &tone,
            RATE,
            MasterBus { gain: 1.0, limiter: true },
            None,
            false,
            &Progress::none(),
        )
        .unwrap()
        .0;
        assert_eq!(limited.clips, 0);
    }

    #[test]
    fn the_curve_follows_short_term_loudness() {
        let mut tone = sine(1_000.0, 0.1, 6.0, 0.0);
        tone.extend(sine(1_000.0, 0.01, 6.0, 0.0));
        let (_, curve) =
            measure_mix(&tone, &tone, RATE, MasterBus::default(), Some(0.5), false, &Progress::none()).unwrap();
        assert_eq!(curve.len(), 24);
        assert!((curve[10].unwrap() - (-20.0)).abs() < 0.2);
        assert!((curve[23].unwrap() - (-40.0)).abs() < 0.2);
    }

    #[test]
    fn match_gain_reaches_the_target_with_and_without_the_limiter() {
        let tone = sine(1_000.0, 0.1, 6.0, 0.0);
        let plain = match_gain(&tone, &tone, RATE, MasterBus::default(), -14.0, &Progress::none())
            .unwrap()
            .unwrap();
        assert!(plain.reached);
        assert!((20.0 * plain.gain.log10() - 6.0).abs() < 0.1, "gain {}", plain.gain);

        // Pushing a peaky signal into the limiter takes more than the plain difference.
        let mut spiky = sine(1_000.0, 0.05, 6.0, 0.0);
        for i in (0..spiky.len()).step_by(RATE as usize) {
            spiky[i] = 0.9;
        }
        let limited = match_gain(
            &spiky,
            &spiky,
            RATE,
            MasterBus { gain: 1.0, limiter: true },
            -18.0,
            &Progress::none(),
        )
        .unwrap()
        .unwrap();
        assert!(limited.reached, "reading {:?}", limited.reading.integrated);
        assert_eq!(limited.reading.clips, 0);

        // A target out of reach says so.
        let quiet = sine(1_000.0, 0.001, 6.0, 0.0);
        let far = match_gain(&quiet, &quiet, RATE, MasterBus::default(), -6.0, &Progress::none())
            .unwrap()
            .unwrap();
        assert!(!far.reached);
        assert!((far.gain - MAX_MATCH_GAIN).abs() < 1e-3);

        assert!(match_gain(&[0.0; 4_800], &[0.0; 4_800], RATE, MasterBus::default(), -14.0, &Progress::none())
            .unwrap()
            .is_none());
    }

    #[test]
    fn the_live_meter_resets_on_request_and_falls_when_stopped() {
        let shared = MeterShared::default();
        let mut live = LiveMeter::new(RATE as f64);
        live.begin(&shared, RATE as f64, true);
        for value in sine(1_000.0, 0.1, 4.0, 0.0) {
            live.push(&shared, value, value);
        }
        let playing = shared.reading();
        assert!((playing.integrated.unwrap() - (-20.0)).abs() < 0.15);
        assert!((playing.seconds - 4.0).abs() < 0.01);

        // Stopped: the bars fall away, the integrated reading stays.
        live.begin(&shared, RATE as f64, false);
        live.push_silence(&shared, RATE as usize * 4);
        let stopped = shared.reading();
        assert_eq!(stopped.momentary, None);
        assert_eq!(stopped.short_term, None);
        assert_eq!(stopped.level, None);
        assert_eq!(stopped.integrated, playing.integrated);
        assert!((stopped.seconds - 4.0).abs() < 0.01);

        shared.reset();
        live.begin(&shared, RATE as f64, true);
        let fresh = shared.reading();
        assert_eq!(fresh.integrated, None);
        assert_eq!(fresh.seconds, 0.0);
    }
}
