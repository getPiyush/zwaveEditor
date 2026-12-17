//! Finding where to slice a loop: the hits (transients) in it.
//!
//! The detector follows the energy of the signal's first difference, which
//! leans on the high end where drum hits announce themselves, in 5 ms steps.
//! A hit is a sharp rise over the steps just before; the strongest rise in
//! each neighbourhood wins, and hits too close together count once.

/// Detection works in steps this long.
const HOP_SECONDS: f64 = 0.005;
/// Two hits closer than this are one.
const MIN_GAP_SECONDS: f64 = 0.05;
/// How many steps back a rise is measured from.
const LOOKBACK: usize = 3;

/// Where the hits start, in frames from the start of `channels`. The first
/// slice always starts at 0. `sensitivity` runs from 0 (only the biggest
/// hits) to 1 (every little one).
pub fn detect_onsets(channels: &[Vec<f32>], rate: u32, sensitivity: f32) -> Vec<usize> {
    let sensitivity = sensitivity.clamp(0.0, 1.0);
    let len = channels.iter().map(Vec::len).max().unwrap_or(0);
    let hop = ((HOP_SECONDS * rate as f64) as usize).max(1);
    let steps = len / hop;
    if steps == 0 {
        return vec![0];
    }

    // Energy of the first difference per step, in dB.
    let mut previous = 0.0f32;
    let mut energy = Vec::with_capacity(steps);
    for step in 0..steps {
        let mut sum = 0.0f32;
        for i in step * hop..(step + 1) * hop {
            let mono = channels.iter().map(|c| c.get(i).copied().unwrap_or(0.0)).sum::<f32>()
                / channels.len().max(1) as f32;
            let diff = mono - previous;
            previous = mono;
            sum += diff * diff;
        }
        energy.push(10.0 * (sum / hop as f32 + 1e-12).log10());
    }

    let loudest = energy.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    // Quieter than this is background, however sharply it rises.
    let floor = loudest - (18.0 + 30.0 * sensitivity);
    // How sharp a rise must be, in dB.
    let threshold = 4.0 + 12.0 * (1.0 - sensitivity);

    let rise: Vec<f32> = (0..steps)
        .map(|k| {
            if energy[k] < floor {
                return 0.0;
            }
            let before: f32 = (1..=LOOKBACK)
                .map(|back| if k >= back { energy[k - back] } else { -120.0 })
                .sum::<f32>()
                / LOOKBACK as f32;
            (energy[k] - before).max(0.0)
        })
        .collect();

    let gap = ((MIN_GAP_SECONDS * rate as f64) as usize / hop).max(1);
    let mut onsets = vec![0usize];
    for k in 0..steps {
        if rise[k] < threshold {
            continue;
        }
        // The sharpest rise around here wins.
        let lo = k.saturating_sub(gap);
        let hi = (k + gap).min(steps - 1);
        if (lo..=hi).any(|j| rise[j] > rise[k] || (rise[j] == rise[k] && j < k)) {
            continue;
        }
        // The hit starts a little before the step that measured it.
        let frame = (k * hop).saturating_sub(hop / 2);
        if frame >= onsets.last().copied().unwrap_or(0) + gap * hop {
            onsets.push(frame);
        }
    }
    onsets
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 44_100;

    /// Quiet hiss with decaying noise bursts at `hits` (seconds, level).
    fn loop_with(hits: &[(f64, f32)], seconds: f64) -> Vec<f32> {
        let mut seed = 12345u32;
        let mut noise = move || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            (seed as f32 / u32::MAX as f32) * 2.0 - 1.0
        };
        let len = (seconds * RATE as f64) as usize;
        let mut out: Vec<f32> = (0..len).map(|_| noise() * 0.002).collect();
        for &(at, level) in hits {
            let start = (at * RATE as f64) as usize;
            for i in 0..(RATE as usize / 8) {
                if start + i < len {
                    out[start + i] += noise() * level * (-(i as f32) / (RATE as f32 * 0.03)).exp();
                }
            }
        }
        out
    }

    #[test]
    fn finds_each_hit_within_a_few_milliseconds() {
        let hits = [(0.1, 0.8), (0.35, 0.5), (0.6, 0.7), (0.85, 0.4)];
        let found = detect_onsets(&[loop_with(&hits, 1.0)], RATE, 0.5);
        assert_eq!(found.len(), 5, "{found:?}");
        assert_eq!(found[0], 0);
        for (onset, (at, _)) in found[1..].iter().zip(hits) {
            let error = (*onset as f64 / RATE as f64 - at).abs();
            assert!(error < 0.008, "found {onset} for a hit at {at}s");
        }
    }

    #[test]
    fn sensitivity_decides_whether_quiet_hits_count() {
        let hits = [(0.1, 0.8), (0.5, 0.8), (0.75, 0.02)];
        let audio = [loop_with(&hits, 1.0)];
        assert_eq!(detect_onsets(&audio, RATE, 0.1).len(), 3, "the faint hit is ignored");
        assert_eq!(detect_onsets(&audio, RATE, 1.0).len(), 4, "and found when asked");
    }

    #[test]
    fn a_hit_right_at_the_start_is_the_first_slice() {
        let found = detect_onsets(&[loop_with(&[(0.0, 0.8), (0.5, 0.8)], 1.0)], RATE, 0.5);
        assert_eq!(found.len(), 2, "{found:?}");
        assert_eq!(found[0], 0);
        assert_eq!(detect_onsets(&[Vec::new()], RATE, 0.5), vec![0]);
    }
}
