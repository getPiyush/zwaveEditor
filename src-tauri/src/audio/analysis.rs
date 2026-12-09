//! Vocal analysis for the beat generator.
//!
//! A vocal track is read for what a beat has to agree with: its tempo and
//! where the bars fall, which sixteenths it leans on, how busy the flow is,
//! the key it is sung in and the chords that fit each bar, and how its lines
//! and verses are laid out. The UI turns that summary into beat patterns; the
//! audio itself never leaves Rust.
//!
//! Everything here is a plain function over sample buffers, like the edits in
//! `edit.rs`, so it is testable without a device. No FFT is needed: onsets come
//! from the energy of three filtered bands, and pitch from a YIN estimator on a
//! decimated signal, which keeps a three-minute take well under a second in a
//! release build.

use serde::Serialize;

use super::decode::DecodedAudio;
use super::engine::sample_at;

/// The rate the onset and phrase analysis runs at.
const ONSET_RATE: f64 = 11_025.0;
/// About 11.6 ms per onset frame at `ONSET_RATE`.
const ONSET_HOP: usize = 128;
/// The rate pitch is tracked at: plenty for a voice's fundamental.
const PITCH_RATE: f64 = 5_512.5;
const PITCH_WINDOW: usize = 256;
const PITCH_HOP: usize = 128;
const PITCH_MIN_HZ: f64 = 70.0;
const PITCH_MAX_HZ: f64 = 1_000.0;
/// YIN's dip threshold: lower is stricter about what counts as a pitch.
const YIN_THRESHOLD: f32 = 0.2;

/// Tempos are searched over this range, then folded into `FOLD_*`.
const MIN_SEARCH_BPM: f64 = 55.0;
const MAX_SEARCH_BPM: f64 = 200.0;
const FOLD_LOW_BPM: f64 = 70.0;
const FOLD_HIGH_BPM: f64 = 160.0;

/// A take shorter than this has too few beats to read a tempo from.
pub const MIN_ANALYSIS_SECS: f64 = 4.0;

/// Gaps shorter than this (or than `LINE_GAP_BEATS`) are breaths between words,
/// not the end of a line.
const MIN_LINE_GAP_SECS: f64 = 0.25;
const LINE_GAP_BEATS: f64 = 0.75;
/// Sound shorter than this on its own is a click or a breath, not a line.
const MIN_LINE_SECS: f64 = 0.2;

const STEPS_PER_BAR: usize = 16;

/// A chord as a root pitch class (0 = C) and its quality.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Chord {
    pub root: u8,
    pub minor: bool,
}

/// One sung line: a stretch of voice between pauses.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Phrase {
    pub start_secs: f64,
    pub end_secs: f64,
}

/// What the beat generator needs to know about a vocal.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct VocalAnalysis {
    pub duration_secs: f64,
    /// The detected tempo, to a hundredth of a BPM; a whole number when the
    /// take lines up with one.
    pub bpm: f64,
    /// 0–1: how clearly the vocal pulses at that tempo.
    pub tempo_confidence: f32,
    /// Where the first bar line falls, in seconds from the start of the clip,
    /// always within the first bar.
    pub downbeat_secs: f64,
    /// Pitch class of the key's tonic, 0 = C.
    pub key_root: u8,
    pub key_minor: bool,
    /// 0–1: how far ahead the chosen key is of the next best.
    pub key_confidence: f32,
    /// A four-bar progression that fits what is sung over each bar of the cycle.
    pub chords: Vec<Chord>,
    /// MIDI note numbers of the sung range, when any pitch was found.
    pub median_note: Option<f32>,
    pub low_note: Option<f32>,
    pub high_note: Option<f32>,
    /// Share of the active time that has a clear pitch: sung rather than spoken.
    pub voiced_ratio: f32,
    /// How strongly the vocal lands on each of the bar's 16 steps, 0–1.
    pub accents: Vec<f32>,
    /// Syllable-like onsets per beat while the voice is active.
    pub onsets_per_beat: f32,
    /// 0–1: share of the accent weight off the main beats.
    pub syncopation: f32,
    /// 0–1: how far the off-beat sixteenths are pushed late.
    pub swing: f32,
    /// Level of the active voice, in dBFS.
    pub loudness_db: f32,
    pub phrases: Vec<Phrase>,
    /// How many bars a line usually takes: 1, 2, 4 or 8.
    pub phrase_bars: u32,
    /// Groups of lines separated by long pauses: verses, or stanzas.
    pub stanzas: u32,
}

/// Reads a vocal. Fails on a take too short or too quiet to analyse.
pub fn analyze(audio: &DecodedAudio) -> Result<VocalAnalysis, String> {
    let duration = audio.duration_secs();
    if duration < MIN_ANALYSIS_SECS {
        return Err(format!(
            "the track is too short to analyse: it needs at least {MIN_ANALYSIS_SECS:.0} seconds"
        ));
    }
    let mono = mono(audio);
    let signal = resample(&mono, audio.sample_rate as f64, ONSET_RATE);

    let frames = onset_frames(&signal);
    let hop_secs = ONSET_HOP as f64 / ONSET_RATE;
    let peak_rms = percentile(&frames.rms, 0.95);
    if peak_rms < 1e-4 {
        return Err("no voice found: the track is silent".to_string());
    }

    let (coarse_bpm, tempo_confidence) = detect_tempo(&frames.onset, hop_secs);
    let (bpm, beat_phase) = refine_grid(&frames.onset, coarse_bpm, hop_secs);
    let period = 60.0 / bpm / hop_secs;

    let phrases = find_phrases(&frames.rms, hop_secs, (60.0 / bpm * LINE_GAP_BEATS).max(MIN_LINE_GAP_SECS));
    let downbeat_frames = find_downbeat(&frames.onset, period, beat_phase, &phrases, hop_secs);
    let downbeat_secs = downbeat_frames * hop_secs;
    let bar_secs = 4.0 * 60.0 / bpm;
    let step_secs = bar_secs / STEPS_PER_BAR as f64;

    let peaks = onset_peaks(&frames.onset, hop_secs);
    let (accents, syncopation, swing) = rhythm_profile(&peaks, downbeat_secs, step_secs);
    let active_secs: f64 = phrases.iter().map(|p| p.end_secs - p.start_secs).sum();
    let beats_active = (active_secs / (60.0 / bpm)).max(1.0);
    let onsets_per_beat = (peaks.len() as f64 / beats_active) as f32;

    let threshold = activity_threshold(&frames.rms);
    let active_rms: Vec<f32> = frames.rms.iter().copied().filter(|r| *r > threshold).collect();
    let mean_sq = active_rms.iter().map(|r| r * r).sum::<f32>() / active_rms.len().max(1) as f32;
    let loudness_db = 10.0 * mean_sq.max(1e-12).log10();

    let pitched = resample(&mono, audio.sample_rate as f64, PITCH_RATE);
    let pitches = track_pitch(&pitched);
    let pitch_hop_secs = PITCH_HOP as f64 / PITCH_RATE;
    let voiced: Vec<&PitchFrame> = pitches.iter().filter(|p| p.note.is_some()).collect();
    let loud_pitch_frames = pitches.iter().filter(|p| p.rms > 0.0).count().max(1);
    let voiced_ratio = voiced.len() as f32 / loud_pitch_frames as f32;

    let mut notes: Vec<f32> = voiced.iter().filter_map(|p| p.note).collect();
    notes.sort_by(f32::total_cmp);
    let note_at = |q: f64| -> Option<f32> {
        (!notes.is_empty()).then(|| notes[((notes.len() - 1) as f64 * q).round() as usize])
    };

    // Pitch classes: for the whole take, and for each bar of a four-bar cycle.
    let mut chroma = [0.0f32; 12];
    let mut bar_chroma = [[0.0f32; 12]; 4];
    for (i, frame) in pitches.iter().enumerate() {
        let Some(note) = frame.note else { continue };
        let class = (note.round() as i32).rem_euclid(12) as usize;
        let weight = frame.rms * frame.clarity;
        chroma[class] += weight;
        let t = i as f64 * pitch_hop_secs + PITCH_WINDOW as f64 / PITCH_RATE / 2.0;
        if t >= downbeat_secs {
            let bar = ((t - downbeat_secs) / bar_secs).floor() as usize;
            bar_chroma[bar % 4][class] += weight;
        }
    }
    let (key_root, key_minor, key_confidence) = detect_key(&chroma);
    let chords = fit_chords(&bar_chroma, key_root, key_minor);

    let phrase_bars = typical_phrase_bars(&phrases, bar_secs);
    let stanzas = count_stanzas(&phrases, bar_secs);

    Ok(VocalAnalysis {
        duration_secs: duration,
        bpm,
        tempo_confidence,
        downbeat_secs,
        key_root,
        key_minor,
        key_confidence,
        chords,
        median_note: note_at(0.5),
        low_note: note_at(0.05),
        high_note: note_at(0.95),
        voiced_ratio,
        accents,
        onsets_per_beat,
        syncopation,
        swing,
        loudness_db,
        phrases,
        phrase_bars,
        stanzas,
    })
}

// ---------- Signal preparation ----------

fn mono(audio: &DecodedAudio) -> Vec<f32> {
    let channels = audio.channel_count().max(1) as f32;
    (0..audio.frame_count())
        .map(|i| audio.channels.iter().map(|c| c[i]).sum::<f32>() / channels)
        .collect()
}

/// Down to `to` Hz: a box filter as wide as the step, then a linear read.
/// Crude, but the analysis only needs envelopes and a voice's fundamental.
fn resample(samples: &[f32], from: f64, to: f64) -> Vec<f32> {
    if samples.is_empty() || from <= 0.0 {
        return Vec::new();
    }
    let ratio = from / to;
    let width = ratio.round().max(1.0) as usize;
    let smoothed: Vec<f32> = if width > 1 {
        let mut out = Vec::with_capacity(samples.len());
        let mut sum = 0.0f64;
        for i in 0..samples.len() {
            sum += samples[i] as f64;
            if i >= width {
                sum -= samples[i - width] as f64;
            }
            out.push((sum / width.min(i + 1) as f64) as f32);
        }
        out
    } else {
        samples.to_vec()
    };
    let count = (samples.len() as f64 / ratio).floor() as usize;
    (0..count).map(|i| sample_at(&smoothed, i as f64 * ratio)).collect()
}

/// A one-pole lowpass, run over a whole buffer.
fn lowpass(samples: &[f32], cutoff: f64, rate: f64) -> Vec<f32> {
    let a = (-2.0 * std::f64::consts::PI * cutoff / rate).exp() as f32;
    let mut state = 0.0f32;
    samples
        .iter()
        .map(|x| {
            state = (1.0 - a) * x + a * state;
            state
        })
        .collect()
}

struct OnsetFrames {
    /// Onset strength per hop, with the local average taken out.
    onset: Vec<f32>,
    /// Level per hop.
    rms: Vec<f32>,
}

/// Spectral-flux-like onset strength from three bands: low (body), mid
/// (vowels) and high (consonants), each as a rise in log energy.
fn onset_frames(signal: &[f32]) -> OnsetFrames {
    let low = lowpass(signal, 300.0, ONSET_RATE);
    let below_high = lowpass(signal, 2_000.0, ONSET_RATE);
    let count = signal.len() / ONSET_HOP;

    let mut onset = Vec::with_capacity(count);
    let mut rms = Vec::with_capacity(count);
    let mut previous = [0.0f32; 3];
    for frame in 0..count {
        let range = frame * ONSET_HOP..(frame + 1) * ONSET_HOP;
        let mut bands = [0.0f32; 3];
        let mut total = 0.0f32;
        for i in range {
            let l = low[i];
            let m = below_high[i] - l;
            let h = signal[i] - below_high[i];
            bands[0] += l * l;
            bands[1] += m * m;
            bands[2] += h * h;
            total += signal[i] * signal[i];
        }
        let mut flux = 0.0f32;
        for (band, energy) in bands.iter().enumerate() {
            let level = (energy / ONSET_HOP as f32 + 1e-9).ln();
            if frame > 0 {
                flux += (level - previous[band]).max(0.0);
            }
            previous[band] = level;
        }
        rms.push((total / ONSET_HOP as f32).sqrt());
        onset.push(flux);
    }

    // Quiet frames contribute only noise to the flux.
    let floor = activity_threshold(&rms);
    for (value, level) in onset.iter_mut().zip(&rms) {
        if *level < floor {
            *value = 0.0;
        }
    }

    // Take out the local average (about half a second) so only rises stand out.
    let half = 22usize;
    let mut prefix = vec![0.0f64; onset.len() + 1];
    for (i, v) in onset.iter().enumerate() {
        prefix[i + 1] = prefix[i] + *v as f64;
    }
    let detrended = (0..onset.len())
        .map(|i| {
            let a = i.saturating_sub(half);
            let b = (i + half + 1).min(onset.len());
            let mean = (prefix[b] - prefix[a]) / (b - a) as f64;
            (onset[i] - mean as f32).max(0.0)
        })
        .collect();
    OnsetFrames { onset: detrended, rms }
}

/// The level above which a frame counts as voice rather than room.
fn activity_threshold(rms: &[f32]) -> f32 {
    (percentile(rms, 0.9) * 0.12).max(0.002)
}

fn percentile(values: &[f32], q: f64) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f32::total_cmp);
    sorted[((sorted.len() - 1) as f64 * q).round() as usize]
}

// ---------- Tempo and the bar grid ----------

/// Autocorrelation of the onset envelope, each lag backed by its double and its
/// quadruple (the half-bar and bar agreeing with the beat), weighted towards
/// common tempos.
/// Returns the tempo and a 0–1 confidence.
fn detect_tempo(onset: &[f32], hop_secs: f64) -> (f64, f32) {
    let min_lag = (60.0 / MAX_SEARCH_BPM / hop_secs).floor() as usize;
    let max_lag = (60.0 / MIN_SEARCH_BPM / hop_secs).ceil() as usize;
    if onset.len() < max_lag * 3 {
        return (90.0, 0.0);
    }
    // Syllable onsets are a frame wide; a little smoothing lets lags that
    // fall between frames still line up.
    let onset: Vec<f32> = (0..onset.len())
        .map(|i| {
            let at = |j: isize| onset.get(j as usize).copied().unwrap_or(0.0);
            let i = i as isize;
            0.25 * at(i - 1) + 0.5 * at(i) + 0.25 * at(i + 1)
        })
        .collect();
    let onset = &onset[..];
    let energy: f64 = onset.iter().map(|v| (*v as f64).powi(2)).sum::<f64>().max(1e-12);
    let autocorr = |lag: usize| -> f64 {
        if lag >= onset.len() {
            return 0.0;
        }
        let sum: f64 = onset[..onset.len() - lag]
            .iter()
            .zip(&onset[lag..])
            .map(|(a, b)| *a as f64 * *b as f64)
            .sum();
        sum / energy
    };
    let raw: Vec<f64> = (0..=max_lag * 4 + 1).map(autocorr).collect();

    let score = |lag: usize| -> f64 {
        let bpm = 60.0 / (lag as f64 * hop_secs);
        // A broad preference for 75–120 BPM, where most vocal music sits.
        let prior = (-0.5 * ((bpm / 98.0).log2() / 0.7).powi(2)).exp();
        // The beat should also line up over two beats and over a whole bar.
        // Multiples land between frames, so each looks a frame or two either side.
        let near = |centre: usize, reach: usize| -> f64 {
            let lo = centre.saturating_sub(reach);
            let hi = (centre + reach).min(raw.len() - 1);
            raw[lo..=hi].iter().copied().fold(0.0, f64::max)
        };
        let support = raw[lag] + 0.5 * near(lag * 2, 2) + 0.5 * near(lag * 4, 4);
        support * (0.4 + 0.6 * prior)
    };

    let scores: Vec<(usize, f64)> = (min_lag..=max_lag).map(|lag| (lag, score(lag))).collect();
    let (best_lag, best) = scores
        .iter()
        .copied()
        .fold((min_lag, f64::MIN), |acc, s| if s.1 > acc.1 { s } else { acc });

    // Parabolic interpolation for a lag between frames.
    let mut lag = best_lag as f64;
    if best_lag > min_lag && best_lag < max_lag {
        let (a, b, c) = (score(best_lag - 1), best, score(best_lag + 1));
        let denom = a - 2.0 * b + c;
        if denom.abs() > 1e-12 {
            lag += (0.5 * (a - c) / denom).clamp(-0.5, 0.5);
        }
    }

    let mut bpm = 60.0 / (lag * hop_secs);
    while bpm < FOLD_LOW_BPM {
        bpm *= 2.0;
    }
    while bpm > FOLD_HIGH_BPM {
        bpm /= 2.0;
    }

    let mean = scores.iter().map(|s| s.1).sum::<f64>() / scores.len() as f64;
    let spread = scores.iter().map(|s| (s.1 - mean).powi(2)).sum::<f64>() / scores.len() as f64;
    let z = (best - mean) / spread.sqrt().max(1e-12);
    let confidence = ((z - 1.5) / 3.5).clamp(0.0, 1.0) as f32;
    (bpm, confidence)
}

/// Sums the onset envelope along a comb of teeth `spacing` frames apart,
/// reading between frames.
fn comb_sum(onset: &[f32], start: f64, spacing: f64) -> f64 {
    let mut sum = 0.0;
    let mut t = start;
    let last = onset.len().saturating_sub(1) as f64;
    while t < last {
        sum += sample_at(onset, t) as f64;
        t += spacing;
    }
    sum
}

/// Pins the tempo down to a hundredth of a BPM, with the beat phase that goes
/// with it. A tempo off by a tenth drifts a beat out of line over a long take,
/// so the coarse estimate is searched finely, comb against the whole take.
/// A take sung to a click at a whole BPM snaps to it. Returns the tempo and
/// the beat phase in frames.
fn refine_grid(onset: &[f32], coarse_bpm: f64, hop_secs: f64) -> (f64, f64) {
    // Smoothed, so the comb reads a little either side of each tooth.
    let smooth: Vec<f32> = (0..onset.len())
        .map(|i| {
            let at = |j: isize| if j < 0 { 0.0 } else { onset.get(j as usize).copied().unwrap_or(0.0) };
            let i = i as isize;
            0.25 * at(i - 1) + 0.5 * at(i) + 0.25 * at(i + 1)
        })
        .collect();
    let best_phase = |bpm: f64| -> (f64, f64) {
        let period = 60.0 / bpm / hop_secs;
        let mut best = (0.0, f64::MIN);
        let mut phase = 0.0;
        while phase < period {
            let score = comb_sum(&smooth, phase, period);
            if score > best.1 {
                best = (phase, score);
            }
            phase += 0.5;
        }
        best
    };

    let mut best = (coarse_bpm, 0.0, f64::MIN);
    let mut bpm = coarse_bpm * 0.985;
    while bpm <= coarse_bpm * 1.015 {
        let (phase, score) = best_phase(bpm);
        if score > best.2 {
            best = (bpm, phase, score);
        }
        bpm += 0.01;
    }
    let whole = best.0.round();
    if (whole - best.0).abs() <= 0.2 {
        let (phase, score) = best_phase(whole);
        if score >= best.2 * 0.97 {
            return (whole, phase);
        }
    }
    ((best.0 * 100.0).round() / 100.0, best.1)
}

/// Settles whether `beat_phase` or the eighth between is the beat, then picks
/// which of the four beats best starts a bar: strong onsets there, and lines
/// starting near it. Returns frames from the start,
/// within the first bar.
fn find_downbeat(onset: &[f32], period: f64, beat_phase: f64, phrases: &[Phrase], hop_secs: f64) -> f64 {
    let comb = |start: f64, spacing: f64| -> f64 {
        let mut sum = 0.0;
        let mut t = start;
        while (t as usize) < onset.len() {
            let i = t.round() as usize;
            // Let each tooth catch a frame either side.
            let lo = i.saturating_sub(1);
            let hi = (i + 1).min(onset.len() - 1);
            sum += onset[lo..=hi].iter().copied().fold(0.0f32, f32::max) as f64;
            t += spacing;
        }
        sum
    };

    // On-beats and off-beat eighths can be about as loud in a busy flow. When
    // they are, and the lines clearly start on the off-beat comb, that is the beat.
    let on_beat = |phase: f64| -> usize {
        phrases
            .iter()
            .filter(|p| {
                let offset = ((p.start_secs / hop_secs - phase) / period).rem_euclid(1.0);
                offset.min(1.0 - offset) < 0.15
            })
            .count()
    };
    let off_phase = beat_phase + period / 2.0;
    // Lines are firm evidence only when most of them agree.
    let lines = phrases.len().max(1) as f64;
    let (on_main, on_off) = (on_beat(beat_phase) as f64, on_beat(off_phase) as f64);
    let lines_say_off = phrases.len() >= 3 && on_off / lines >= 0.6 && on_main / lines <= 0.2;
    let beat_phase = if comb(off_phase, period) > 0.5 * comb(beat_phase, period) && lines_say_off {
        off_phase
    } else {
        beat_phase
    };

    let bar = period * 4.0;
    let strong = best_onset(onset) as f64;
    let mut downbeat = beat_phase;
    let mut best = f64::MIN;
    for beat in 0..4 {
        let candidate = beat_phase + beat as f64 * period;
        let mut score = comb(candidate, bar);
        // Lines tend to start on (or just before) the bar.
        for phrase in phrases {
            let frames = phrase.start_secs / hop_secs;
            let offset = ((frames - candidate) / bar).fract().rem_euclid(1.0);
            let distance = offset.min(1.0 - offset) * bar / period;
            if distance < 0.5 {
                score += strong * (1.0 - distance * 2.0);
            }
        }
        if score > best {
            best = score;
            downbeat = candidate;
        }
    }
    downbeat.rem_euclid(bar)
}

fn best_onset(onset: &[f32]) -> f32 {
    percentile(onset, 0.98).max(1e-6)
}

/// Local maxima of the onset envelope that stand out: syllables, roughly.
fn onset_peaks(onset: &[f32], hop_secs: f64) -> Vec<(f64, f32)> {
    let mean = onset.iter().sum::<f32>() / onset.len().max(1) as f32;
    let var = onset.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / onset.len().max(1) as f32;
    let threshold = mean + 0.5 * var.sqrt();
    let min_gap = (0.07 / hop_secs).round() as usize;

    let mut peaks: Vec<(usize, f32)> = Vec::new();
    for i in 1..onset.len().saturating_sub(1) {
        let v = onset[i];
        if v <= threshold || v < onset[i - 1] || v < onset[i + 1] {
            continue;
        }
        match peaks.last_mut() {
            Some(last) if i - last.0 < min_gap => {
                if v > last.1 {
                    *last = (i, v);
                }
            }
            _ => peaks.push((i, v)),
        }
    }
    peaks.into_iter().map(|(i, v)| (i as f64 * hop_secs, v)).collect()
}

/// Folds the syllables onto one bar of sixteenths. Returns the accent per step
/// (0–1), the syncopation (0–1) and the swing (0–1).
fn rhythm_profile(peaks: &[(f64, f32)], downbeat: f64, step: f64) -> (Vec<f32>, f32, f32) {
    let mut accents = vec![0.0f32; STEPS_PER_BAR];
    let mut late = 0.0f64;
    let mut late_weight = 0.0f64;
    for &(t, strength) in peaks {
        let position = (t - downbeat) / step;
        let index = position.round();
        let slot = (index as i64).rem_euclid(STEPS_PER_BAR as i64) as usize;
        accents[slot] += strength;
        // How late an off-beat sixteenth lands, as a share of half a step.
        if slot % 2 == 1 {
            late += (position - index) * strength as f64;
            late_weight += strength as f64;
        }
    }
    let total: f32 = accents.iter().sum();
    let max = accents.iter().copied().fold(0.0f32, f32::max).max(1e-9);
    let off_beat: f32 = accents
        .iter()
        .enumerate()
        .filter(|(i, _)| i % 4 != 0)
        .map(|(_, v)| v)
        .sum();
    let syncopation = if total > 0.0 { (off_beat / total - 0.5).max(0.0) * 2.0 } else { 0.0 };
    let swing = if late_weight > 0.0 { ((late / late_weight) * 2.0).clamp(0.0, 1.0) as f32 } else { 0.0 };
    (accents.iter().map(|v| v / max).collect(), syncopation.min(1.0), swing)
}

// ---------- Lines and verses ----------

/// Stretches of voice between pauses.
fn find_phrases(rms: &[f32], hop_secs: f64, min_gap: f64) -> Vec<Phrase> {
    let threshold = activity_threshold(rms);
    let mut raw: Vec<(f64, f64)> = Vec::new();
    let mut start: Option<usize> = None;
    for (i, level) in rms.iter().enumerate() {
        match (start, *level >= threshold) {
            (None, true) => start = Some(i),
            (Some(s), false) => {
                raw.push((s as f64 * hop_secs, i as f64 * hop_secs));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        raw.push((s as f64 * hop_secs, rms.len() as f64 * hop_secs));
    }

    let mut merged: Vec<(f64, f64)> = Vec::new();
    for (s, e) in raw {
        match merged.last_mut() {
            Some(last) if s - last.1 < min_gap => last.1 = e,
            _ => merged.push((s, e)),
        }
    }
    merged
        .into_iter()
        .filter(|(s, e)| e - s >= MIN_LINE_SECS)
        .map(|(start_secs, end_secs)| Phrase { start_secs, end_secs })
        .collect()
}

/// How many bars apart lines usually start, snapped to 1, 2, 4 or 8.
fn typical_phrase_bars(phrases: &[Phrase], bar_secs: f64) -> u32 {
    let mut spans: Vec<f64> = phrases
        .windows(2)
        .map(|w| (w[1].start_secs - w[0].start_secs) / bar_secs)
        .filter(|bars| *bars < 9.0)
        .collect();
    if spans.is_empty() {
        let longest = phrases.iter().map(|p| (p.end_secs - p.start_secs) / bar_secs).fold(0.0, f64::max);
        spans.push(longest.max(1.0));
    }
    spans.sort_by(f64::total_cmp);
    let median = spans[spans.len() / 2];
    // Snap in log space, so 1.4 bars reads as 1 and 1.5 as 2.
    [1u32, 2, 4, 8]
        .into_iter()
        .min_by(|a, b| {
            let da = (median.max(0.25).log2() - (*a as f64).log2()).abs();
            let db = (median.max(0.25).log2() - (*b as f64).log2()).abs();
            da.total_cmp(&db)
        })
        .unwrap_or(2)
}

/// Verses: groups of lines split by a pause of at least a bar and a half (and
/// 2.5 s). A bar's rest between lines is breathing room, not a new verse.
fn count_stanzas(phrases: &[Phrase], bar_secs: f64) -> u32 {
    if phrases.is_empty() {
        return 0;
    }
    let long_gap = (1.5 * bar_secs).max(2.5);
    1 + phrases
        .windows(2)
        .filter(|w| w[1].start_secs - w[0].end_secs >= long_gap)
        .count() as u32
}

// ---------- Pitch, key and chords ----------

struct PitchFrame {
    /// MIDI note, when the frame has a clear pitch.
    note: Option<f32>,
    /// 0 for frames too quiet to count.
    rms: f32,
    /// 1 minus YIN's dip depth: how periodic the frame is.
    clarity: f32,
}

/// YIN over the decimated signal.
fn track_pitch(signal: &[f32]) -> Vec<PitchFrame> {
    let min_tau = (PITCH_RATE / PITCH_MAX_HZ).floor() as usize;
    let max_tau = (PITCH_RATE / PITCH_MIN_HZ).ceil() as usize;
    let span = PITCH_WINDOW + max_tau;
    if signal.len() < span {
        return Vec::new();
    }
    let levels: Vec<f32> = (0..=(signal.len() - span) / PITCH_HOP)
        .map(|f| {
            let w = &signal[f * PITCH_HOP..f * PITCH_HOP + PITCH_WINDOW];
            (w.iter().map(|x| x * x).sum::<f32>() / PITCH_WINDOW as f32).sqrt()
        })
        .collect();
    let floor = (percentile(&levels, 0.9) * 0.15).max(0.002);

    let mut diff = vec![0.0f32; max_tau + 1];
    levels
        .iter()
        .enumerate()
        .map(|(f, &rms)| {
            if rms < floor {
                return PitchFrame { note: None, rms: 0.0, clarity: 0.0 };
            }
            let x = &signal[f * PITCH_HOP..f * PITCH_HOP + span];
            for tau in 1..=max_tau {
                diff[tau] = (0..PITCH_WINDOW).map(|j| (x[j] - x[j + tau]).powi(2)).sum();
            }
            // Cumulative mean normalised difference.
            let mut running = 0.0f32;
            let mut cmnd = vec![1.0f32; max_tau + 1];
            for tau in 1..=max_tau {
                running += diff[tau];
                cmnd[tau] = if running > 0.0 { diff[tau] * tau as f32 / running } else { 1.0 };
            }
            let mut found = None;
            let mut tau = min_tau.max(2);
            while tau < max_tau {
                if cmnd[tau] < YIN_THRESHOLD {
                    while tau + 1 < max_tau && cmnd[tau + 1] < cmnd[tau] {
                        tau += 1;
                    }
                    found = Some(tau);
                    break;
                }
                tau += 1;
            }
            match found {
                Some(tau) => {
                    let (a, b, c) = (cmnd[tau - 1], cmnd[tau], cmnd[tau + 1]);
                    let denom = a - 2.0 * b + c;
                    let shift = if denom.abs() > 1e-9 { (0.5 * (a - c) / denom).clamp(-0.5, 0.5) } else { 0.0 };
                    let hz = PITCH_RATE / (tau as f64 + shift as f64);
                    let note = (69.0 + 12.0 * (hz / 440.0).log2()) as f32;
                    PitchFrame { note: Some(note), rms, clarity: (1.0 - b).clamp(0.0, 1.0) }
                }
                None => PitchFrame { note: None, rms, clarity: 0.0 },
            }
        })
        .collect()
}

/// Krumhansl–Kessler key profiles, from C.
const MAJOR_PROFILE: [f32; 12] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE: [f32; 12] = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

fn correlation(a: &[f32; 12], b: &[f32; 12]) -> f32 {
    let ma = a.iter().sum::<f32>() / 12.0;
    let mb = b.iter().sum::<f32>() / 12.0;
    let (mut num, mut da, mut db) = (0.0, 0.0, 0.0);
    for i in 0..12 {
        num += (a[i] - ma) * (b[i] - mb);
        da += (a[i] - ma).powi(2);
        db += (b[i] - mb).powi(2);
    }
    if da <= 0.0 || db <= 0.0 {
        0.0
    } else {
        num / (da * db).sqrt()
    }
}

/// The key whose profile best matches the sung pitch classes. With no pitch at
/// all (a spoken or whispered take) it falls back to A minor, a common home for
/// beats, with no confidence.
pub fn detect_key(chroma: &[f32; 12]) -> (u8, bool, f32) {
    if chroma.iter().sum::<f32>() <= 0.0 {
        return (9, true, 0.0);
    }
    let mut scored: Vec<(u8, bool, f32)> = Vec::with_capacity(24);
    for root in 0..12u8 {
        for (minor, profile) in [(false, &MAJOR_PROFILE), (true, &MINOR_PROFILE)] {
            let mut rotated = [0.0f32; 12];
            for i in 0..12 {
                rotated[(i + root as usize) % 12] = profile[i];
            }
            scored.push((root, minor, correlation(chroma, &rotated)));
        }
    }
    scored.sort_by(|a, b| b.2.total_cmp(&a.2));
    let (root, minor, best) = scored[0];
    let confidence = ((best - scored[1].2) * 8.0 + best.max(0.0) * 0.5).clamp(0.0, 1.0);
    (root, minor, confidence)
}

/// The key's six usable triads as (semitones above the tonic, minor).
fn diatonic_triads(minor: bool) -> [(u8, bool); 6] {
    if minor {
        // i, III, iv, v, VI, VII
        [(0, true), (3, false), (5, true), (7, true), (8, false), (10, false)]
    } else {
        // I, ii, iii, IV, V, vi
        [(0, false), (2, true), (4, true), (5, false), (7, false), (9, true)]
    }
}

/// The progression a key falls back on: I–V–vi–IV, or i–VI–III–VII.
fn default_progression(root: u8, minor: bool) -> Vec<Chord> {
    let degrees: [(u8, bool); 4] = if minor {
        [(0, true), (8, false), (3, false), (10, false)]
    } else {
        [(0, false), (7, false), (9, true), (5, false)]
    };
    degrees
        .iter()
        .map(|&(interval, m)| Chord { root: (root + interval) % 12, minor: m })
        .collect()
}

/// For each bar of the four-bar cycle, the diatonic triad that best covers
/// what is sung over it. Bars with too little pitch take the key's default.
fn fit_chords(bar_chroma: &[[f32; 12]; 4], root: u8, minor: bool) -> Vec<Chord> {
    let fallback = default_progression(root, minor);
    let loudest = bar_chroma
        .iter()
        .map(|c| c.iter().sum::<f32>())
        .fold(0.0f32, f32::max);
    let mut chords: Vec<Chord> = bar_chroma
        .iter()
        .enumerate()
        .map(|(bar, chroma)| {
            let total: f32 = chroma.iter().sum();
            if loudest <= 0.0 || total < loudest * 0.15 {
                return fallback[bar];
            }
            let mut best = (fallback[bar], f32::MIN);
            for (interval, m) in diatonic_triads(minor) {
                let r = (root + interval) as usize % 12;
                let third = (r + if m { 3 } else { 4 }) % 12;
                let fifth = (r + 7) % 12;
                let covered = chroma[r] + 0.8 * chroma[third] + 0.6 * chroma[fifth];
                // A small nudge towards the default, so ties keep a sensible shape.
                let bias = if fallback[bar].root as usize == r { 0.05 * total } else { 0.0 };
                let score = covered / total + bias / total;
                if score > best.1 {
                    best = (Chord { root: r as u8, minor: m }, score);
                }
            }
            best.0
        })
        .collect();
    // A single chord held for four bars goes nowhere: let the cycle move.
    if chords.iter().all(|c| *c == chords[0]) {
        let start = fallback.iter().position(|c| *c == chords[0]).unwrap_or(0);
        chords = (0..4).map(|i| fallback[(start + i) % 4]).collect();
    }
    chords
}

// ---------- Preview with the vocal ----------

/// Mixes a stretch of the vocal, from `start_secs`, under a rendered beat of
/// the same length, so a variation can be auditioned against the voice. The
/// sum is pulled back under 0.98 if it goes over.
pub fn mix_vocal(beat: &mut DecodedAudio, vocal: &DecodedAudio, start_secs: f64, gain: f32) {
    let rate = beat.sample_rate as f64;
    let frames = beat.frame_count();
    let vocal_channels = vocal.channel_count();
    if vocal_channels == 0 || frames == 0 {
        return;
    }
    for (c, channel) in beat.channels.iter_mut().enumerate() {
        let source = &vocal.channels[c.min(vocal_channels - 1)];
        for (i, sample) in channel.iter_mut().enumerate() {
            let position = (start_secs + i as f64 / rate) * vocal.sample_rate as f64;
            *sample += gain * sample_at(source, position);
        }
    }
    let peak = beat
        .channels
        .iter()
        .flat_map(|c| c.iter())
        .fold(0.0f32, |m, s| m.max(s.abs()));
    if peak > 0.98 {
        let scale = 0.98 / peak;
        beat.channels.iter_mut().flat_map(|c| c.iter_mut()).for_each(|s| *s *= scale);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 44_100;

    fn audio(samples: Vec<f32>) -> DecodedAudio {
        DecodedAudio { channels: vec![samples], sample_rate: RATE, codec: "test".into(), bits_per_sample: None }
    }

    fn midi_hz(note: f64) -> f64 {
        440.0 * 2f64.powf((note - 69.0) / 12.0)
    }

    /// A synthetic "vocal": sung syllables on chosen sixteenths of each bar,
    /// each a harmonic tone at a note of the melody, with a rest between lines.
    fn sung(bpm: f64, bars: usize, steps: &[usize], melody: &[f64], line_bars: usize) -> DecodedAudio {
        let step = 60.0 / bpm / 4.0;
        let lead_in = 0.37; // so the grid does not start at zero
        let total = ((lead_in + bars as f64 * 16.0 * step + 1.0) * RATE as f64) as usize;
        let mut out = vec![0.0f32; total];
        let mut syllable = 0usize;
        for bar in 0..bars {
            // The last bar of each line is a rest.
            if line_bars > 1 && bar % line_bars == line_bars - 1 {
                continue;
            }
            for &s in steps {
                let t0 = lead_in + (bar * 16 + s) as f64 * step;
                let hz = midi_hz(melody[syllable % melody.len()]);
                syllable += 1;
                let len = (step * 1.6 * RATE as f64) as usize;
                let start = (t0 * RATE as f64) as usize;
                for i in 0..len {
                    let t = i as f64 / RATE as f64;
                    let env = (1.0 - i as f64 / len as f64).powf(1.5) * (t * 400.0).min(1.0);
                    let tone = (0..4)
                        .map(|h| (2.0 * std::f64::consts::PI * hz * (h + 1) as f64 * t).sin() / (h + 1) as f64)
                        .sum::<f64>();
                    if let Some(o) = out.get_mut(start + i) {
                        *o += (0.3 * env * tone) as f32;
                    }
                }
            }
        }
        audio(out)
    }

    #[test]
    fn finds_the_tempo_of_a_sung_line() {
        for bpm in [84.0, 96.0, 120.0] {
            let take = sung(bpm, 16, &[0, 4, 6, 8, 12, 14], &[57.0, 60.0, 64.0], 0);
            let a = analyze(&take).unwrap();
            assert!((a.bpm - bpm).abs() < 2.0, "expected {bpm}, got {}", a.bpm);
        }
    }

    #[test]
    fn lines_up_the_bar_with_the_singing() {
        let bpm = 90.0;
        let take = sung(bpm, 16, &[0, 3, 6, 8, 10, 12], &[60.0], 0);
        let a = analyze(&take).unwrap();
        let beat = 60.0 / bpm;
        // The lead-in is 0.37 s: the grid should land on a beat of it.
        let off = ((a.downbeat_secs - 0.37) / beat).rem_euclid(1.0);
        assert!(off.min(1.0 - off) < 0.12, "downbeat {} is off the beat", a.downbeat_secs);
    }

    #[test]
    fn takes_the_beat_lines_start_on_when_off_beats_are_as_loud() {
        let bpm = 92.0;
        // As many syllables on the off-beat eighths as on the beats.
        let take = sung(bpm, 16, &[0, 2, 3, 4, 6, 8, 10, 11, 12, 14], &[62.0, 65.0, 69.0], 4);
        let a = analyze(&take).unwrap();
        let bar = 4.0 * 60.0 / bpm;
        let off = ((a.downbeat_secs - 0.37) / bar).rem_euclid(1.0);
        assert!(off.min(1.0 - off) < 0.03, "downbeat {} is not on the bar", a.downbeat_secs);
    }

    #[test]
    fn hears_the_key_and_the_range() {
        // A minor: A C E G, sung around A3.
        let take = sung(95.0, 16, &[0, 2, 4, 8, 10, 12], &[57.0, 60.0, 64.0, 67.0, 64.0, 60.0, 57.0, 62.0], 0);
        let a = analyze(&take).unwrap();
        let name = (a.key_root, a.key_minor);
        assert!(name == (9, true) || name == (0, false), "got {:?}", name);
        let median = a.median_note.unwrap();
        assert!((55.0..66.0).contains(&median), "median {median}");
        assert_eq!(a.chords.len(), 4);
        assert!(a.voiced_ratio > 0.5);
    }

    #[test]
    fn counts_lines_and_their_length() {
        let take = sung(90.0, 16, &[0, 4, 8, 12], &[60.0], 4);
        let a = analyze(&take).unwrap();
        // Four lines of three bars each, one bar of rest: lines start every 4 bars.
        assert_eq!(a.phrase_bars, 4);
        assert!((3..=5).contains(&a.phrases.len()), "{} phrases", a.phrases.len());
    }

    #[test]
    fn a_long_pause_starts_a_new_verse() {
        let line = |start: f64| Phrase { start_secs: start, end_secs: start + 2.0 };
        // Lines a bar's rest apart, then an eight-second break, then more lines.
        let phrases = [line(0.0), line(4.6), line(9.2), line(19.2), line(23.8)];
        assert_eq!(count_stanzas(&phrases, 2.6), 2);
    }

    #[test]
    fn accents_follow_the_syllables() {
        let take = sung(90.0, 16, &[0, 6, 10], &[60.0], 0);
        let a = analyze(&take).unwrap();
        let top: Vec<usize> = {
            let mut idx: Vec<usize> = (0..16).collect();
            idx.sort_by(|x, y| a.accents[*y].total_cmp(&a.accents[*x]));
            idx[..3].to_vec()
        };
        // The bar may be read a beat off; the spacing between accents must hold.
        let mut rel: Vec<usize> = top.iter().map(|s| (s + 16 - top.iter().min().unwrap()) % 16).collect();
        rel.sort();
        let patterns = [[0, 6, 10], [0, 4, 10], [0, 6, 12]];
        assert!(patterns.iter().any(|p| p.to_vec() == rel), "accents {:?} bpm {} down {} {:?}", top, a.bpm, a.downbeat_secs, a.accents);
    }

    #[test]
    fn rejects_silence_and_short_takes() {
        assert!(analyze(&audio(vec![0.0; RATE as usize * 10])).is_err());
        assert!(analyze(&audio(vec![0.1; RATE as usize])).is_err());
    }

    #[test]
    fn a_spoken_take_still_gets_a_key() {
        let (root, minor, confidence) = detect_key(&[0.0; 12]);
        assert_eq!((root, minor), (9, true));
        assert_eq!(confidence, 0.0);
    }

    #[test]
    fn mixing_the_vocal_stays_under_the_ceiling() {
        let mut beat = DecodedAudio {
            channels: vec![vec![0.9; 1000], vec![0.9; 1000]],
            sample_rate: RATE,
            codec: "pattern".into(),
            bits_per_sample: None,
        };
        mix_vocal(&mut beat, &audio(vec![0.9; 2000]), 0.0, 1.0);
        let peak = beat.channels[0].iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(peak <= 0.98 + 1e-6);
    }
}
