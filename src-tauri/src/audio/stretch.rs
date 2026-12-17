//! Changing length without changing pitch, and pitch without changing length.
//!
//! Time-stretching is WSOLA (waveform-similarity overlap-add): the output is
//! built from short overlapping windows of the input, each taken from close to
//! where it "should" come from but nudged so its waveform lines up with the
//! one before. That keeps the pitch and avoids the phasey smear of a plain
//! overlap-add. The search runs on a mono mix and every channel takes the same
//! window, so the stereo picture holds. Pitch shifting stretches, then
//! resamples back to the original length.

use super::engine::sample_at;
use super::progress::Progress;

/// The shortest and longest a stretch may make audio.
pub const MIN_FACTOR: f64 = 0.25;
pub const MAX_FACTOR: f64 = 4.0;

/// The most a pitch shift may move, in semitones.
pub const MAX_SEMITONES: f64 = 24.0;

/// Window length and how far either side a window may move to line up.
const WINDOW_SECONDS: f64 = 0.04;
const SEARCH_SECONDS: f64 = 0.012;

/// The coarse search compares every `COARSE`th sample at every `COARSE`th
/// offset, then refines around the best match.
const COARSE: usize = 4;

/// Stretches every channel by `factor` (2 is twice as long), keeping pitch.
pub fn stretch(channels: &[Vec<f32>], rate: u32, factor: f64, progress: &Progress) -> Result<Vec<Vec<f32>>, String> {
    if !(MIN_FACTOR..=MAX_FACTOR).contains(&factor) || !factor.is_finite() {
        return Err(format!("a stretch must be between {MIN_FACTOR}x and {MAX_FACTOR}x"));
    }
    let input_len = channels.iter().map(Vec::len).max().unwrap_or(0);
    let output_len = (input_len as f64 * factor).round() as usize;
    if input_len == 0 || output_len == 0 {
        return Err("there is nothing to stretch".to_string());
    }
    if (factor - 1.0).abs() < 1e-9 {
        return Ok(channels.to_vec());
    }

    let window = (((WINDOW_SECONDS * rate as f64) as usize).max(64) / 2) * 2;
    let hop = window / 2;
    let search = ((SEARCH_SECONDS * rate as f64) as usize).max(COARSE);
    let shape: Vec<f32> = (0..window)
        .map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / window as f32).cos())
        .collect();

    let mono: Vec<f32> = (0..input_len)
        .map(|i| channels.iter().map(|c| c.get(i).copied().unwrap_or(0.0)).sum::<f32>() / channels.len() as f32)
        .collect();
    // Reads past either end are silence.
    let at = |signal: &[f32], i: isize| -> f32 {
        if i < 0 {
            0.0
        } else {
            signal.get(i as usize).copied().unwrap_or(0.0)
        }
    };
    let similarity = |a: isize, b: isize, step: usize| -> f32 {
        let mut sum = 0.0;
        let mut k = 0;
        while k < window {
            sum += at(&mono, a + k as isize) * at(&mono, b + k as isize);
            k += step;
        }
        sum
    };

    let half = (window / 2) as isize;
    let frames = output_len / hop + 2;
    let mut out = vec![vec![0.0f32; output_len]; channels.len()];
    let mut weight = vec![0.0f32; output_len];
    // Where the previous window started in the input.
    let mut previous: Option<isize> = None;

    for k in 0..frames {
        if k % 64 == 0 {
            progress.tick(k, frames)?;
        }
        // Window k is centred on output sample k * hop.
        let out_start = (k * hop) as isize - half;
        let anchor = ((k * hop) as f64 / factor).round() as isize - half;
        let from = match previous {
            None => anchor,
            Some(previous) => {
                // What would follow on seamlessly from the last window.
                let natural = previous + hop as isize;
                let lo = anchor - search as isize;
                let hi = anchor + search as isize;
                let mut best = (anchor, f32::NEG_INFINITY);
                let mut p = lo;
                while p <= hi {
                    let score = similarity(p, natural, COARSE);
                    if score > best.1 {
                        best = (p, score);
                    }
                    p += COARSE as isize;
                }
                let coarse = best.0;
                let mut best = (coarse, f32::NEG_INFINITY);
                for p in (coarse - COARSE as isize).max(lo)..=(coarse + COARSE as isize).min(hi) {
                    let score = similarity(p, natural, 1);
                    if score > best.1 {
                        best = (p, score);
                    }
                }
                best.0
            }
        };
        previous = Some(from);

        for i in 0..window {
            let o = out_start + i as isize;
            if o < 0 || o as usize >= output_len {
                continue;
            }
            let o = o as usize;
            let w = shape[i];
            weight[o] += w;
            for (channel, source) in out.iter_mut().zip(channels) {
                channel[o] += at(source, from + i as isize) * w;
            }
        }
    }

    for channel in out.iter_mut() {
        for (sample, &w) in channel.iter_mut().zip(&weight) {
            if w > 1e-3 {
                *sample /= w;
            }
        }
    }
    Ok(out)
}

/// Moves pitch by `semitones` without changing length: stretches, then
/// resamples back.
pub fn shift_pitch(
    channels: &[Vec<f32>],
    rate: u32,
    semitones: f64,
    progress: &Progress,
) -> Result<Vec<Vec<f32>>, String> {
    if !semitones.is_finite() || semitones.abs() > MAX_SEMITONES {
        return Err(format!("a pitch shift must be within {MAX_SEMITONES} semitones"));
    }
    let ratio = 2f64.powf(semitones / 12.0);
    let stretched = stretch(channels, rate, ratio, progress)?;
    Ok(stretched
        .iter()
        .zip(channels)
        .map(|(long, original)| (0..original.len()).map(|i| sample_at(long, i as f64 * ratio)).collect())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 44_100;

    fn tone(hz: f64, seconds: f64) -> Vec<f32> {
        (0..(seconds * RATE as f64) as usize)
            .map(|i| (0.5 * (std::f64::consts::TAU * hz * i as f64 / RATE as f64).sin()) as f32)
            .collect()
    }

    /// The strongest frequency, from zero crossings over the middle of the signal.
    fn frequency(signal: &[f32]) -> f64 {
        let middle = &signal[signal.len() / 4..signal.len() * 3 / 4];
        let crossings = middle.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count();
        crossings as f64 / (middle.len() as f64 / RATE as f64)
    }

    fn rms(signal: &[f32]) -> f32 {
        (signal.iter().map(|s| s * s).sum::<f32>() / signal.len() as f32).sqrt()
    }

    #[test]
    fn stretching_changes_length_but_not_pitch() {
        let source = tone(220.0, 1.0);
        for factor in [0.5, 0.8, 1.25, 2.0] {
            let out = stretch(&[source.clone(), source.clone()], RATE, factor, &Progress::none()).unwrap();
            assert_eq!(out[0].len(), (source.len() as f64 * factor).round() as usize);
            let hz = frequency(&out[0]);
            assert!((hz - 220.0).abs() < 3.0, "factor {factor}: {hz} Hz");
            // Windows line up, so the level holds rather than dipping where they overlap.
            let middle = &out[0][out[0].len() / 4..out[0].len() * 3 / 4];
            assert!((rms(middle) - 0.3536).abs() < 0.03, "factor {factor}: rms {}", rms(middle));
            assert_eq!(out[0], out[1]);
        }
    }

    #[test]
    fn a_stretch_keeps_where_things_happen_in_proportion() {
        // A click halfway through ends up halfway through.
        let mut source = vec![0.0f32; RATE as usize];
        for i in 0..200 {
            source[RATE as usize / 2 + i] = 0.8;
        }
        let out = stretch(&[source], RATE, 1.5, &Progress::none()).unwrap();
        let first = out[0].iter().position(|s| s.abs() > 0.3).unwrap() as f64;
        let expected = RATE as f64 * 0.75;
        assert!((first - expected).abs() < RATE as f64 * 0.02, "click at {first}, want about {expected}");
    }

    #[test]
    fn pitch_shifts_keep_the_length() {
        let source = tone(220.0, 1.0);
        for (semitones, want) in [(12.0, 440.0), (-12.0, 110.0), (7.0, 329.6)] {
            let out = shift_pitch(&[source.clone()], RATE, semitones, &Progress::none()).unwrap();
            assert_eq!(out[0].len(), source.len());
            let hz = frequency(&out[0]);
            assert!((hz - want).abs() < want * 0.02, "{semitones} st: {hz} Hz");
        }
    }

    #[test]
    fn out_of_range_requests_are_refused() {
        let source = vec![tone(220.0, 0.1)];
        assert!(stretch(&source, RATE, 5.0, &Progress::none()).is_err());
        assert!(stretch(&source, RATE, f64::NAN, &Progress::none()).is_err());
        assert!(shift_pitch(&source, RATE, 30.0, &Progress::none()).is_err());
        assert!(stretch(&[Vec::new()], RATE, 2.0, &Progress::none()).is_err());
    }
}
