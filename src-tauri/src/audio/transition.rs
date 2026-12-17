//! Transition sounds for electronic music, made to the session tempo: a snare
//! roll and a riser that build into a drop, and a downlifter and an impact
//! that land on it. Rolls and risers end exactly on a bar line, so placed to
//! end at the drop they lead straight into it.

use std::f32::consts::TAU;

use serde::Deserialize;

use super::decode::DecodedAudio;

/// The rate transitions are rendered at, as patterns are.
const RATE: u32 = 48_000;
/// Peak level a transition is normalised to.
const PEAK: f32 = 0.85;
/// The longest a transition can be, in bars.
pub const MAX_BARS: u32 = 16;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "TransitionKind"))]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// Snare hits that speed up (quarters, eighths, sixteenths, thirty-seconds)
    /// and get louder and higher towards the drop.
    SnareRoll,
    /// White noise sweeping up through a filter, with a rising tone under it.
    Riser,
    /// The reverse of a riser: a sweep falling away after the drop.
    Downlifter,
    /// A deep boom with a long tail, for the first beat of a drop.
    Impact,
}

/// xorshift32 noise, so every render is identical.
struct Noise(u32);

impl Noise {
    fn next(&mut self) -> f32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        (x as f32 / u32::MAX as f32) * 2.0 - 1.0
    }
}

/// A state-variable filter giving band-pass and low-pass, smooth to sweep.
#[derive(Default)]
struct Svf {
    low: f32,
    band: f32,
}

impl Svf {
    fn process(&mut self, input: f32, cutoff: f32, damping: f32) -> (f32, f32) {
        let f = 2.0 * (std::f32::consts::PI * cutoff.clamp(20.0, RATE as f32 * 0.24) / (RATE as f32 * 2.0)).sin();
        for _ in 0..2 {
            let high = input - self.low - damping * self.band;
            self.band += f * high;
            self.low += f * self.band;
        }
        (self.band, self.low)
    }
}

/// Renders a transition `bars` bars long at `bpm`. The impact ignores `bars`
/// beyond setting how long its tail may ring.
pub fn render(kind: Kind, bars: u32, bpm: f32) -> Result<DecodedAudio, String> {
    if !(bpm.is_finite() && (20.0..=400.0).contains(&bpm)) {
        return Err("the tempo is out of range".to_string());
    }
    let bars = bars.clamp(1, MAX_BARS);
    let beat = 60.0 / bpm;
    let seconds = bars as f32 * 4.0 * beat;
    let frames = (seconds * RATE as f32).round() as usize;
    let (mut left, mut right) = match kind {
        Kind::SnareRoll => snare_roll(bars, beat, frames),
        Kind::Riser => riser(frames, false),
        Kind::Downlifter => riser(frames, true),
        Kind::Impact => impact(frames.min(RATE as usize * 4)),
    };

    let peak = left.iter().chain(&right).fold(0.0f32, |m, s| m.max(s.abs()));
    if peak > 1e-9 {
        let scale = PEAK / peak;
        left.iter_mut().chain(right.iter_mut()).for_each(|s| *s *= scale);
    }
    Ok(DecodedAudio {
        channels: vec![left, right],
        sample_rate: RATE,
        codec: "transition".into(),
        bits_per_sample: None,
    })
}

/// One snare hit: a pitched body and a burst of filtered noise.
fn snare_hit(pitch: f32, noise: &mut Noise) -> Vec<f32> {
    let length = (0.18 * RATE as f32) as usize;
    let mut filter = Svf::default();
    (0..length)
        .map(|i| {
            let t = i as f32 / RATE as f32;
            let body = (TAU * 190.0 * pitch * t).sin() * (-t * 30.0).exp() * 0.5;
            let (band, _) = filter.process(noise.next(), 4_000.0 * pitch, 0.9);
            (body + band * (-t * 22.0).exp()) * (t / 0.001).min(1.0)
        })
        .collect()
}

/// Where each hit of a roll lands, in beats, and how far through the roll it is.
/// The last bar runs in thirty-seconds; each bar before it halves the rate.
pub fn roll_hits(bars: u32) -> Vec<f32> {
    let mut hits = Vec::new();
    for bar in 0..bars {
        // The last bar is 32nds (8 a beat), the one before 16ths, then 8ths, then quarters.
        let from_end = bars - 1 - bar;
        let per_beat = (8u32 >> from_end.min(3)).max(1);
        for k in 0..(4 * per_beat) {
            hits.push(bar as f32 * 4.0 + k as f32 / per_beat as f32);
        }
    }
    hits
}

fn snare_roll(bars: u32, beat: f32, frames: usize) -> (Vec<f32>, Vec<f32>) {
    let mut left = vec![0.0f32; frames];
    let mut right = vec![0.0f32; frames];
    let mut noise = Noise(0x5a4e);
    let total_beats = bars as f32 * 4.0;
    for at in roll_hits(bars) {
        let progress = at / total_beats;
        // Louder and higher as it nears the drop.
        let level = 0.25 + 0.75 * progress * progress;
        let pitch = 1.0 + 0.6 * progress;
        let start = (at * beat * RATE as f32).round() as usize;
        // Alternate a touch left and right, as two sticks would.
        let (gl, gr) = if (at * 8.0).round() as i64 % 2 == 0 { (1.0, 0.85) } else { (0.85, 1.0) };
        for (k, s) in snare_hit(pitch, &mut noise).into_iter().enumerate() {
            let i = start + k;
            if i >= frames {
                break;
            }
            left[i] += s * level * gl;
            right[i] += s * level * gr;
        }
    }
    (left, right)
}

/// A noise sweep with a tone under it, rising over the length, or falling
/// for a downlifter.
fn riser(frames: usize, falling: bool) -> (Vec<f32>, Vec<f32>) {
    let mut noise_l = Noise(0x7153);
    let mut noise_r = Noise(0x3517);
    let mut filters = [Svf::default(), Svf::default()];
    let mut phase = 0.0f32;
    let mut left = Vec::with_capacity(frames);
    let mut right = Vec::with_capacity(frames);
    for i in 0..frames {
        let x = i as f32 / frames.max(1) as f32;
        let p = if falling { 1.0 - x } else { x };
        // Exponential sweeps sound even to the ear.
        let cutoff = 200.0 * 60f32.powf(p);
        let level = if falling { (1.0 - x).powi(2) } else { x.powf(1.5) };
        let (band_l, _) = filters[0].process(noise_l.next(), cutoff, 0.5);
        let (band_r, _) = filters[1].process(noise_r.next(), cutoff, 0.5);
        let tone_hz = 110.0 * 8f32.powf(p);
        phase = (phase + tone_hz / RATE as f32).fract();
        let tone = (TAU * phase).sin() * 0.25;
        // A short fade at each end, so nothing clicks.
        let edge = (i as f32 / 240.0).min(1.0) * ((frames - i) as f32 / 240.0).min(1.0);
        left.push((band_l + tone) * level * edge);
        right.push((band_r + tone) * level * edge);
    }
    (left, right)
}

/// A falling sine boom with a noise crack and a long, dark tail.
fn impact(frames: usize) -> (Vec<f32>, Vec<f32>) {
    let mut noise = Noise(0x1a9c);
    let mut tails = [Svf::default(), Svf::default()];
    let mut phase = 0.0f32;
    let mut left = Vec::with_capacity(frames);
    let mut right = Vec::with_capacity(frames);
    let seconds = frames as f32 / RATE as f32;
    for i in 0..frames {
        let t = i as f32 / RATE as f32;
        let freq = 40.0 + 120.0 * (-t * 12.0).exp();
        phase = (phase + freq / RATE as f32).fract();
        let boom = (TAU * phase).sin() * (-t * 1.8).exp();
        let crack = noise.next() * (-t * 40.0).exp() * 0.6;
        let decay = (-t * 2.5).exp() * 0.35;
        let (_, tail_l) = tails[0].process(noise.next(), 900.0, 1.0);
        let (_, tail_r) = tails[1].process(noise.next(), 900.0, 1.0);
        let end = ((seconds - t) / 0.05).clamp(0.0, 1.0);
        left.push((boom + crack + tail_l * decay) * end * (t / 0.0005).min(1.0));
        right.push((boom + crack + tail_r * decay) * end * (t / 0.0005).min(1.0));
    }
    (left, right)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rms(samples: &[f32]) -> f32 {
        (samples.iter().map(|s| s * s).sum::<f32>() / samples.len().max(1) as f32).sqrt()
    }

    #[test]
    fn transitions_are_exactly_their_bars_long() {
        for kind in [Kind::SnareRoll, Kind::Riser, Kind::Downlifter] {
            let audio = render(kind, 4, 120.0).unwrap();
            // Four bars at 120 BPM is eight seconds.
            assert_eq!(audio.frame_count(), 8 * RATE as usize, "{kind:?}");
            assert!(audio.channels[0].iter().all(|s| s.is_finite() && s.abs() <= PEAK + 1e-4));
        }
    }

    #[test]
    fn a_roll_speeds_up_into_the_last_bar() {
        let hits = roll_hits(4);
        let in_bar = |bar: f32| hits.iter().filter(|&&h| h >= bar * 4.0 && h < bar * 4.0 + 4.0).count();
        assert_eq!([in_bar(0.0), in_bar(1.0), in_bar(2.0), in_bar(3.0)], [4, 8, 16, 32]);
        // A one-bar roll is all thirty-seconds.
        assert_eq!(roll_hits(1).len(), 32);
        // Longer rolls start in quarters.
        assert_eq!(roll_hits(6).iter().filter(|&&h| h < 4.0).count(), 4);
    }

    #[test]
    fn a_roll_and_a_riser_build_while_a_downlifter_falls() {
        let level = |kind: Kind, from: f32, to: f32| {
            let left = &render(kind, 4, 120.0).unwrap().channels[0];
            let n = left.len() as f32;
            rms(&left[(from * n) as usize..(to * n) as usize])
        };
        assert!(level(Kind::SnareRoll, 0.85, 1.0) > level(Kind::SnareRoll, 0.0, 0.15) * 2.0);
        assert!(level(Kind::Riser, 0.85, 1.0) > level(Kind::Riser, 0.0, 0.15) * 2.0);
        assert!(level(Kind::Downlifter, 0.0, 0.15) > level(Kind::Downlifter, 0.85, 1.0) * 2.0);
    }

    #[test]
    fn an_impact_hits_hard_and_rings_out() {
        let audio = render(Kind::Impact, 2, 120.0).unwrap();
        let left = &audio.channels[0];
        assert!(rms(&left[..4_800]) > rms(&left[left.len() - 4_800..]) * 10.0);
        assert!(left.len() <= 4 * RATE as usize);
    }

    #[test]
    fn rejects_a_nonsense_tempo() {
        assert!(render(Kind::Riser, 4, f32::NAN).is_err());
        assert!(render(Kind::Riser, 4, 0.0).is_err());
    }
}
