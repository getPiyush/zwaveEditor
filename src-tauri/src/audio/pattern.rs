//! Step patterns: a grid of sixteenth notes rendered into an ordinary clip,
//! which then lives on the timeline like any imported file.
//!
//! Rendering is a plain function from a `Pattern` to a `DecodedAudio`, in the
//! same shape as the edits in `edit.rs`, so it is testable without a device.

use super::progress::Progress;
use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;

use super::decode::{self, DecodedAudio};
use super::engine::sample_at;
use super::patch::{self, Patch};
use super::synth::{self, Voice};

/// Patterns are rendered at this rate; the mixer resamples as it does for any clip.
pub const PATTERN_RATE: u32 = 44_100;

/// The longest pattern. At 90 BPM this is about 9 minutes of audio.
const MAX_BARS: u32 = 200;

/// The most a preview renders. The grid only repeats, so a loop this long sounds
/// the same as the whole pattern, and edits stay quick however long it is.
pub const PREVIEW_BARS: u32 = 8;

/// The pattern's own grid is a sixteenth note per step; a row may use a
/// finer or a triplet grid of its own (see `Division`).
const STEPS_PER_BEAT: f64 = 4.0;

/// A bar of 4/4 in sixteenth-note steps.
pub const STEPS_PER_BAR: usize = 16;

/// The longest a single row can be before it loops: eight bars, so a melody
/// fits inside the preview loop.
pub const MAX_ROW_BARS: usize = PREVIEW_BARS as usize;

/// How finely a row's steps divide the beat.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "StepDivision"))]
#[serde(rename_all = "camelCase")]
pub enum Division {
    /// Four steps a beat: the usual grid.
    #[default]
    Sixteenth,
    /// Eight a beat, for hat rolls and fast fills.
    ThirtySecond,
    /// Three a beat: eighth-note triplets, for shuffles and 12/8 feels.
    EighthTriplet,
    /// Six a beat: sixteenth-note triplets, for trap hats and rolls.
    SixteenthTriplet,
}

impl Division {
    pub fn steps_per_beat(self) -> usize {
        match self {
            Division::Sixteenth => 4,
            Division::ThirtySecond => 8,
            Division::EighthTriplet => 3,
            Division::SixteenthTriplet => 6,
        }
    }

    pub fn steps_per_bar(self) -> usize {
        4 * self.steps_per_beat()
    }

    fn is_triplet(self) -> bool {
        matches!(self, Division::EighthTriplet | Division::SixteenthTriplet)
    }

    /// How far swing pushes step `index`, in seconds. Swing bends time within
    /// each pair of sixteenths so the second lands later; thirty-seconds
    /// follow the same bend, keeping their order. Triplets already swing, so
    /// they are left as they are.
    fn swing_offset(self, index: usize, swing: f64, sixteenth: f64) -> f64 {
        if swing <= 0.0 || self.is_triplet() {
            return 0.0;
        }
        // Where the step falls within its pair of sixteenths, in sixteenths (0..2).
        let per_sixteenth = self.steps_per_beat() / 4;
        let t = (index % (2 * per_sixteenth)) as f64 / per_sixteenth as f64;
        let push = swing * 0.5;
        let warped = if t < 1.0 { t * (1.0 + push) } else { 1.0 + push + (t - 1.0) * (1.0 - push) };
        (warped - t) * sixteenth
    }
}

/// Where a summed pattern is pulled back to if the rows add up past it.
const PATTERN_CEILING: f32 = 0.98;

/// How long a choked hit takes to fade out when the next one cuts it off.
const CHOKE_FADE_SECONDS: f64 = 0.006;

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RowSound {
    /// One of the built-in voices.
    Synth { voice: Voice },
    /// The EDM synth, with the patch it plays.
    Analog { patch: Patch },
    /// A one-shot loaded from a file. `name` is what the UI shows for it;
    /// rendering only needs the path.
    Sample {
        path: String,
        #[serde(default)]
        name: String,
        /// A chopped loop: where each slice starts in the file, in seconds.
        /// Each step's note then picks a slice (0 is the first) rather than
        /// a pitch, and the slice plays as it was recorded.
        #[serde(default)]
        #[cfg_attr(test, ts(as = "Option<Vec<f64>>", optional))]
        slices: Vec<f64>,
    },
}

/// The most slices a chopped loop may have.
pub const MAX_SLICES: usize = 64;

/// Fades at a slice's edges, so cutting mid-waveform doesn't click.
const SLICE_FADE_IN_SECONDS: f64 = 0.001;
const SLICE_FADE_OUT_SECONDS: f64 = 0.004;

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PatternRow {
    /// The UI's handle on the row. Rendering doesn't use it.
    #[serde(default)]
    pub id: String,
    pub sound: RowSound,
    /// One entry per sixteenth note; the row repeats every `steps.len()` steps.
    /// Drum rows are usually one bar, while a melody can run several bars
    /// before it comes round again.
    pub steps: Vec<bool>,
    #[serde(default = "unity")]
    pub gain: f32,
    /// Left/right balance: -1 is left only, 0 both as they are, 1 right only.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<f32>", optional))]
    pub pan: f32,
    /// MIDI note number, for tuned voices and for repitching samples (60 = as recorded).
    #[serde(default = "middle_c")]
    pub note: f32,
    /// A note per step, for melodies. A missing or null entry plays `note`.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<Option<f32>>>", optional))]
    pub step_notes: Vec<Option<f32>>,
    /// How hard each step is hit, 0 to 1, for accents and ghost notes. A
    /// missing or null entry is full strength.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<Option<f32>>>", optional))]
    pub velocities: Vec<Option<f32>>,
    /// Steps that slide in from the note before rather than starting a new
    /// one: the note is held and its pitch bends over the patch's glide.
    /// Only the EDM synth slides; other sounds play these steps as usual.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<bool>>", optional))]
    pub slides: Vec<bool>,
    /// Each hit cuts the previous one off, like a single 808 or an open hat.
    #[serde(default)]
    pub choke: bool,
    #[serde(default)]
    pub muted: bool,
    /// The row's grid: sixteenths unless it says otherwise. Its steps run
    /// `division.steps_per_bar()` to the bar.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Division>", optional))]
    pub division: Division,
}

impl PatternRow {
    /// Seconds between this row's steps at `bpm`.
    pub fn step_seconds(&self, bpm: f64) -> f64 {
        60.0 / bpm / self.division.steps_per_beat() as f64
    }
}

fn unity() -> f32 {
    1.0
}

fn middle_c() -> f32 {
    60.0
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Pattern {
    pub bpm: f64,
    /// How long the rendered clip is, in bars of 4/4. Each row loops on its
    /// own length within it.
    pub bars: u32,
    /// 0 is straight; 1 pushes every off-beat sixteenth halfway to the next step.
    #[serde(default)]
    pub swing: f32,
    pub rows: Vec<PatternRow>,
    /// Splits the clip into stretches that play and stretches of silence, such
    /// as 2 bars, a 3-bar gap, then 3 bars. Each playing stretch starts every
    /// row from its beginning. Empty means the whole clip plays; otherwise the
    /// sections add up to `bars`.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<Section>>", optional))]
    pub sections: Vec<Section>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "PatternSection"))]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub bars: u32,
    /// A gap: nothing starts in it, though sounds already ringing carry on.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub rest: bool,
}

impl Pattern {
    pub fn step_seconds(&self) -> f64 {
        60.0 / self.bpm / STEPS_PER_BEAT
    }

    pub fn duration_secs(&self) -> f64 {
        self.step_seconds() * self.total_steps() as f64
    }

    fn total_steps(&self) -> usize {
        STEPS_PER_BAR * self.bars as usize
    }

    /// The pattern cut to its first `bars` bars, sections and all.
    pub fn truncated(&self, bars: u32) -> Pattern {
        let mut left = bars.min(self.bars);
        let mut sections = Vec::new();
        for section in &self.sections {
            if left == 0 {
                break;
            }
            let take = section.bars.min(left);
            sections.push(Section { bars: take, ..*section });
            left -= take;
        }
        Pattern {
            bars: bars.min(self.bars),
            sections,
            ..self.clone()
        }
    }

    /// For each step of the clip, on a grid of `per_bar` steps a bar, the
    /// step within its playing section, or None in a gap.
    fn section_steps(&self, per_bar: usize) -> Vec<Option<usize>> {
        if self.sections.is_empty() {
            return (0..per_bar * self.bars as usize).map(Some).collect();
        }
        self.sections
            .iter()
            .flat_map(|section| {
                let steps = per_bar * section.bars as usize;
                (0..steps).map(move |i| (!section.rest).then_some(i))
            })
            .collect()
    }

    fn validate(&self) -> Result<(), String> {
        if !self.bpm.is_finite() || !(20.0..=400.0).contains(&self.bpm) {
            return Err(format!("tempo must be between 20 and 400 BPM, not {}", self.bpm));
        }
        if self.bars == 0 || self.bars > MAX_BARS {
            return Err(format!("a pattern must be between 1 and {MAX_BARS} bars long"));
        }
        if !self.sections.is_empty() {
            if self.sections.iter().any(|s| s.bars == 0) {
                return Err("every section of the length needs at least 1 bar".to_string());
            }
            let sum: u32 = self.sections.iter().map(|s| s.bars).sum();
            if sum != self.bars {
                return Err(format!(
                    "the sections add up to {sum} bars but the pattern is {} bars",
                    self.bars
                ));
            }
        }
        if self.rows.is_empty() {
            return Err("the pattern has no rows".to_string());
        }
        if self.rows.iter().any(|r| r.steps.len() > MAX_ROW_BARS * r.division.steps_per_bar()) {
            return Err(format!("a row can be at most {MAX_ROW_BARS} bars long"));
        }
        for row in &self.rows {
            if let RowSound::Sample { slices, .. } = &row.sound {
                if slices.len() > MAX_SLICES {
                    return Err(format!("a chopped loop can have at most {MAX_SLICES} slices"));
                }
                let in_order = slices.iter().all(|s| s.is_finite() && *s >= 0.0)
                    && slices.windows(2).all(|pair| pair[0] < pair[1]);
                if !in_order {
                    return Err("a chopped loop's slices must run in order".to_string());
                }
            }
        }
        Ok(())
    }
}

/// Renders the pattern to a stereo clip, `bars` bars long.
///
/// Sounds that ring past the end wrap round to the start, so the clip loops
/// seamlessly — repeat it or paste it end to end and every tail carries over.
pub fn render(pattern: &Pattern) -> Result<DecodedAudio, String> {
    render_with(pattern, &Progress::none())
}

/// `render`, reporting progress row by row and stopping if cancelled.
pub fn render_with(pattern: &Pattern, progress: &Progress) -> Result<DecodedAudio, String> {
    pattern.validate()?;

    let rate = PATTERN_RATE as f64;
    let total = (pattern.duration_secs() * rate).round() as usize;
    if total == 0 {
        return Err("the pattern is too short to render".to_string());
    }
    let sixteenth = pattern.step_seconds();
    let swing = pattern.swing.clamp(0.0, 1.0) as f64;
    // Rows on the same grid share their section layout.
    let mut grids: HashMap<usize, Vec<Option<usize>>> = HashMap::new();

    let mut left = vec![0.0f32; total];
    let mut right = vec![0.0f32; total];

    let rows = pattern.rows.len();
    for (row_index, row) in pattern.rows.iter().enumerate() {
        progress.set(row_index as f32 / rows as f32)?;
        if row.muted || row.gain <= 0.0 || !row.steps.iter().any(|on| *on) {
            continue;
        }
        let gain = row.gain.clamp(0.0, 2.0);
        // A balance, not a pan law: the far side drops and the near side stays
        // put, so a centred row sounds exactly as it does without one.
        let pan = row.pan.clamp(-1.0, 1.0);
        let (left_gain, right_gain) = ((1.0 - pan).min(1.0), (1.0 + pan).min(1.0));
        let division = row.division;
        let step = row.step_seconds(pattern.bpm);
        let section_steps = grids
            .entry(division.steps_per_bar())
            .or_insert_with(|| pattern.section_steps(division.steps_per_bar()));

        // Every onset in the whole clip, in frames, with the note it plays.
        // The row loops on its own length, so a one-bar drum row and a
        // four-bar melody run side by side; a row longer than the clip is cut.
        // Gaps start nothing, and each playing section starts the row afresh.
        let slides = matches!(row.sound, RowSound::Analog { .. });
        let mut starts: Vec<Onset> = Vec::new();
        // Which unbroken run of the row a step is in: a gap or a section
        // starting again begins a new one, and a slide never crosses into it.
        let mut run = 0usize;
        let mut last_local: Option<usize> = None;
        for (step_index, local) in section_steps.iter().enumerate() {
            let Some(local) = *local else {
                last_local = None;
                continue;
            };
            if last_local.is_none_or(|last| local <= last) {
                run += 1;
            }
            last_local = Some(local);
            let index = local % row.steps.len();
            if !row.steps[index] {
                continue;
            }
            let swung = division.swing_offset(step_index, swing, sixteenth);
            let seconds = step_index as f64 * step + swung;
            let note = row.step_notes.get(index).copied().flatten().unwrap_or(row.note);
            let velocity = row
                .velocities
                .get(index)
                .copied()
                .flatten()
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 1.0))
                .unwrap_or(1.0);
            starts.push(Onset {
                start: ((seconds * rate).round() as usize) % total,
                at: seconds,
                note,
                velocity,
                slide: slides && row.slides.get(index).copied().unwrap_or(false),
                run,
            });
        }
        starts.sort_by_key(|onset| onset.start);
        starts.dedup_by_key(|onset| onset.start);

        // A slid step joins the note before it, in the same run, into one phrase.
        let mut phrases: Vec<(usize, f32, Vec<(f32, f32)>)> = Vec::new();
        let mut previous: Option<&Onset> = None;
        for onset in &starts {
            let joins = onset.slide && previous.is_some_and(|p| p.run == onset.run && p.start < onset.start);
            match phrases.last_mut() {
                // Times are made relative to the phrase's first onset below.
                Some((_, _, notes)) if joins => notes.push((onset.at as f32, onset.note)),
                _ => phrases.push((onset.start, onset.velocity, vec![(onset.at as f32, onset.note)])),
            }
            previous = Some(onset);
        }
        for (_, _, notes) in &mut phrases {
            let origin = notes[0].0;
            notes.iter_mut().for_each(|n| n.0 -= origin);
        }

        // Each distinct note (or phrase) is rendered, or decoded and repitched, once.
        let mut hits: HashMap<Vec<u32>, Hit> = HashMap::new();
        // A sample row's file is decoded once, however many notes it plays.
        let mut source: Option<DecodedAudio> = None;
        let fade = (CHOKE_FADE_SECONDS * rate) as usize;
        for (k, (start, velocity, notes)) in phrases.iter().enumerate() {
            let (start, velocity) = (*start, *velocity);
            let key: Vec<u32> = notes.iter().flat_map(|(at, note)| [at.to_bits(), note.to_bits()]).collect();
            let hit = match hits.entry(key) {
                std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::hash_map::Entry::Vacant(entry) => entry.insert(row_hit(row, notes, step, &mut source)?),
            };
            // A choked hit plays until the next onset (wrapping), then fades.
            let limit = if row.choke && phrases.len() > 1 {
                let next = phrases.get(k + 1).map(|p| p.0).unwrap_or(phrases[0].0 + total);
                (next - start + fade).min(hit.frames())
            } else if row.choke {
                hit.frames().min(total)
            } else {
                hit.frames()
            };
            let cut_from = if row.choke { limit.saturating_sub(fade) } else { usize::MAX };

            for i in 0..limit {
                let mut level = gain * velocity;
                if i >= cut_from {
                    level *= 1.0 - (i - cut_from) as f32 / fade.max(1) as f32;
                }
                let at = (start + i) % total;
                left[at] += hit.left[i] * level * left_gain;
                right[at] += hit.right[i] * level * right_gain;
            }
        }
    }

    // Rows can sum past full scale; pull the whole pattern down rather than clip.
    let peak = left
        .iter()
        .chain(right.iter())
        .fold(0.0f32, |m, s| m.max(s.abs()));
    if peak > PATTERN_CEILING {
        let scale = PATTERN_CEILING / peak;
        left.iter_mut().chain(right.iter_mut()).for_each(|s| *s *= scale);
    }

    Ok(DecodedAudio {
        channels: vec![left, right],
        sample_rate: PATTERN_RATE,
        codec: "pattern".into(),
        bits_per_sample: None,
    })
}

/// One lit step of a row, where it lands and what it plays.
struct Onset {
    /// Frame in the clip.
    start: usize,
    /// Seconds into the clip, before wrapping.
    at: f64,
    note: f32,
    velocity: f32,
    slide: bool,
    run: usize,
}

/// One stereo hit for a row, at the pattern rate.
struct Hit {
    left: Vec<f32>,
    right: Vec<f32>,
}

impl Hit {
    fn frames(&self) -> usize {
        self.left.len()
    }
}

/// A row's hit for a phrase: one note, or (on the EDM synth) notes slid together.
fn row_hit(
    row: &PatternRow,
    notes: &[(f32, f32)],
    step: f64,
    source: &mut Option<DecodedAudio>,
) -> Result<Hit, String> {
    let note = notes[0].1;
    match &row.sound {
        RowSound::Analog { patch } => {
            let (left, right) = patch::render_phrase(patch, notes, step, PATTERN_RATE);
            Ok(Hit { left, right })
        }
        RowSound::Synth { voice } => {
            let mono = synth::render(*voice, note, PATTERN_RATE);
            Ok(Hit {
                left: mono.clone(),
                right: mono,
            })
        }
        RowSound::Sample { path, slices, .. } => {
            if source.is_none() {
                *source = Some(decode::decode_file(Path::new(path)).map_err(|e| {
                    let name = Path::new(path)
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| path.clone());
                    format!("could not load {name}: {e}")
                })?);
            }
            let audio = source.as_ref().expect("decoded above");
            if slices.is_empty() {
                Ok(resample_hit(audio, note))
            } else {
                Ok(slice_hit(audio, slices, note))
            }
        }
    }
}

/// One slice of a chopped loop, at the pattern rate, as it was recorded.
/// `note` picks the slice; one out of range plays nothing.
fn slice_hit(audio: &DecodedAudio, slices: &[f64], note: f32) -> Hit {
    let index = note.round();
    let rate = audio.sample_rate as f64;
    let total = audio.frame_count();
    let bounds = (index >= 0.0 && (index as usize) < slices.len().min(MAX_SLICES)).then(|| {
        let i = index as usize;
        let start = ((slices[i].max(0.0) * rate) as usize).min(total);
        let end = slices
            .get(i + 1)
            .map(|next| ((next.max(0.0) * rate) as usize).min(total))
            .unwrap_or(total)
            .max(start);
        (start, end)
    });
    let Some((start, end)) = bounds else {
        return Hit { left: Vec::new(), right: Vec::new() };
    };
    let step = rate / PATTERN_RATE as f64;
    let frames = ((end - start) as f64 / step).floor() as usize;
    let fade_in = (SLICE_FADE_IN_SECONDS * PATTERN_RATE as f64) as usize;
    let fade_out = (SLICE_FADE_OUT_SECONDS * PATTERN_RATE as f64) as usize;
    let read = |channel: &[f32]| -> Vec<f32> {
        let slice = &channel[start.min(channel.len())..end.min(channel.len())];
        (0..frames)
            .map(|i| {
                let edge = (i as f32 / fade_in.max(1) as f32)
                    .min((frames - i) as f32 / fade_out.max(1) as f32)
                    .min(1.0);
                sample_at(slice, i as f64 * step) * edge
            })
            .collect()
    };
    let left = read(&audio.channels[0]);
    let right = if audio.channels.len() > 1 { read(&audio.channels[1]) } else { left.clone() };
    Hit { left, right }
}

/// Converts a sample to the pattern rate, repitched so that note 60 plays it
/// as recorded and each semitone up plays it faster (and shorter).
fn resample_hit(audio: &DecodedAudio, note: f32) -> Hit {
    let pitch = 2f64.powf((note as f64 - 60.0) / 12.0).clamp(0.125, 8.0);
    let step = audio.sample_rate as f64 / PATTERN_RATE as f64 * pitch;
    let frames = (audio.frame_count() as f64 / step).floor() as usize;
    let read = |channel: &[f32]| -> Vec<f32> {
        (0..frames).map(|i| sample_at(channel, i as f64 * step)).collect()
    };
    let left = read(&audio.channels[0]);
    let right = if audio.channels.len() > 1 {
        read(&audio.channels[1])
    } else {
        left.clone()
    };
    Hit { left, right }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(voice: Voice, on: &[usize]) -> PatternRow {
        let mut steps = vec![false; 16];
        for i in on {
            steps[*i] = true;
        }
        PatternRow {
            id: String::new(),
            sound: RowSound::Synth { voice },
            steps,
            gain: 1.0,
            pan: 0.0,
            note: 45.0,
            step_notes: Vec::new(),
            velocities: Vec::new(),
            slides: Vec::new(),
            choke: false,
            muted: false,
            division: Division::Sixteenth,
        }
    }

    fn peak(samples: &[f32]) -> f32 {
        samples.iter().fold(0.0f32, |m, s| m.max(s.abs()))
    }

    #[test]
    fn balance_moves_a_row_between_the_channels() {
        let render_at = |pan: f32| {
            let mut snare = row(Voice::Snare, &[0]);
            snare.gain = 0.5;
            snare.pan = pan;
            render(&pattern(vec![snare], 1)).unwrap()
        };

        let centre = render_at(0.0);
        assert_eq!(centre.channels[0], centre.channels[1]);

        let left = render_at(-1.0);
        assert_eq!(left.channels[0], centre.channels[0], "the near side is untouched");
        assert_eq!(peak(&left.channels[1]), 0.0);

        let right = render_at(1.0);
        assert_eq!(peak(&right.channels[0]), 0.0);
        assert_eq!(right.channels[1], centre.channels[1]);

        let leaning = render_at(0.5);
        assert!((peak(&leaning.channels[0]) - peak(&centre.channels[0]) * 0.5).abs() < 1e-5);
        assert_eq!(leaning.channels[1], centre.channels[1]);
    }

    #[test]
    fn balance_applies_to_one_row_only() {
        let mut hard_left = row(Voice::Snare, &[0]);
        hard_left.gain = 0.5;
        hard_left.pan = -1.0;
        let mut centred = row(Voice::Kick, &[0]);
        centred.gain = 0.5;

        let both = render(&pattern(vec![hard_left, centred.clone()], 1)).unwrap();
        let kick = render(&pattern(vec![centred], 1)).unwrap();
        assert_eq!(both.channels[1], kick.channels[1], "only the kick reaches the right");
        assert_ne!(both.channels[0], kick.channels[0]);
    }

    fn pattern(rows: Vec<PatternRow>, bars: u32) -> Pattern {
        Pattern {
            bpm: 90.0,
            bars,
            swing: 0.0,
            rows,
            sections: Vec::new(),
        }
    }

    fn sections(list: &[(u32, bool)]) -> Vec<Section> {
        list.iter().map(|&(bars, rest)| Section { bars, rest }).collect()
    }

    fn energy(samples: &[f32]) -> f32 {
        samples.iter().map(|x| x * x).sum()
    }

    #[test]
    fn gaps_are_silent_and_each_section_starts_the_rows_afresh() {
        // 2 bars, a 3-bar gap, then 3 bars of a two-bar melody.
        let mut p = pattern(vec![melody(&[57.0, 64.0])], 8);
        p.sections = sections(&[(2, false), (3, true), (3, false)]);
        let audio = render(&p).unwrap();
        let bar = bar_frames();
        assert_eq!(audio.frame_count(), 8 * bar);
        let ch = &audio.channels[0];

        // The last bar of the gap is silent once the tail of bar 2 has died away.
        assert_eq!(energy(&ch[4 * bar..5 * bar]), 0.0);
        // The second section opens with the melody's first bar, not its second.
        assert!(worst_difference(&ch[5 * bar..5 * bar + 4000], &ch[..4000]) < 1e-5);
    }

    #[test]
    fn sections_must_add_up_to_the_length() {
        let mut p = pattern(vec![row(Voice::Kick, &[0])], 8);
        p.sections = sections(&[(2, false), (3, true)]);
        assert!(p.validate().is_err());
        p.sections = sections(&[(2, false), (0, true), (6, false)]);
        assert!(p.validate().is_err());
        p.sections = sections(&[(2, false), (6, true)]);
        assert!(p.validate().is_ok());
    }

    #[test]
    fn truncating_keeps_the_sections_that_fit() {
        let mut p = pattern(vec![row(Voice::Kick, &[0])], 12);
        p.sections = sections(&[(2, false), (3, true), (7, false)]);
        let short = p.truncated(8);
        assert_eq!(short.bars, 8);
        assert_eq!(short.sections, sections(&[(2, false), (3, true), (3, false)]));
        assert!(short.validate().is_ok());
    }

    fn first_onset(samples: &[f32]) -> usize {
        samples.iter().position(|s| s.abs() > 1e-3).unwrap()
    }

    #[test]
    fn length_goes_up_to_200_bars() {
        assert!(pattern(vec![row(Voice::Kick, &[0])], 200).validate().is_ok());
        assert!(pattern(vec![row(Voice::Kick, &[0])], 201).validate().is_err());
    }

    #[test]
    fn length_is_exactly_the_bars_asked_for() {
        // 90 BPM: a bar of 4/4 is 2.6667s.
        let audio = render(&pattern(vec![row(Voice::Kick, &[0])], 4)).unwrap();
        let expected = (4.0 * 4.0 * 60.0 / 90.0 * PATTERN_RATE as f64).round() as usize;
        assert_eq!(audio.frame_count(), expected);
        assert_eq!(audio.channel_count(), 2);
    }

    #[test]
    fn hits_land_on_their_steps() {
        let audio = render(&pattern(vec![row(Voice::Snare, &[4])], 1)).unwrap();
        // Step 4 = beat 2 = 60/90 s in.
        let expected = (60.0 / 90.0 * PATTERN_RATE as f64).round() as usize;
        let onset = first_onset(&audio.channels[0]);
        assert!(onset >= expected && onset < expected + 64, "onset {onset}, want {expected}");
    }

    #[test]
    fn swing_delays_only_the_offbeat_sixteenths() {
        let mut swung = pattern(vec![row(Voice::ClosedHat, &[1])], 1);
        swung.swing = 0.5;
        let straight = render(&pattern(vec![row(Voice::ClosedHat, &[1])], 1)).unwrap();
        let swung = render(&swung).unwrap();
        let step = 60.0 / 90.0 / 4.0 * PATTERN_RATE as f64;
        let shift = first_onset(&swung.channels[0]) as f64 - first_onset(&straight.channels[0]) as f64;
        assert!((shift - step * 0.25).abs() < 4.0, "shifted {shift} frames");

        // An on-beat step does not move.
        let mut on_beat = pattern(vec![row(Voice::ClosedHat, &[2])], 1);
        on_beat.swing = 0.5;
        let a = first_onset(&render(&on_beat).unwrap().channels[0]);
        let b = first_onset(&render(&pattern(vec![row(Voice::ClosedHat, &[2])], 1)).unwrap().channels[0]);
        assert_eq!(a, b);
    }

    #[test]
    fn tails_wrap_round_so_the_clip_loops() {
        // A chime on the last step rings well past the end of a short bar.
        let audio = render(&pattern(vec![row(Voice::Chime, &[15])], 1)).unwrap();
        assert!(audio.channels[0][100].abs() > 1e-3, "the tail should carry into the start");
    }

    #[test]
    fn choke_cuts_each_hit_at_the_next() {
        let mut bass = row(Voice::Bass808, &[0, 8]);
        bass.choke = true;
        let choked = render(&pattern(vec![bass.clone()], 1)).unwrap();
        bass.choke = false;
        let open = render(&pattern(vec![bass], 1)).unwrap();
        // Just before the second hit the choked 808 has faded out, the open one rings on.
        let second = (2.0 * 60.0 / 90.0 * PATTERN_RATE as f64).round() as usize;
        let just_after = second + (CHOKE_FADE_SECONDS * PATTERN_RATE as f64) as usize + 10;
        // Compare energy just after the second onset: the open version has two 808s stacked.
        let energy = |s: &[f32]| s[just_after..just_after + 2000].iter().map(|x| x * x).sum::<f32>();
        assert!(energy(&open.channels[0]) != energy(&choked.channels[0]));
    }

    #[test]
    fn a_full_kit_never_clips() {
        let rows = vec![
            row(Voice::Kick, &[0, 3, 8, 10]),
            row(Voice::Bass808, &[0, 3, 8, 10]),
            row(Voice::Snare, &[4, 12]),
            row(Voice::Clap, &[4, 12]),
            row(Voice::ClosedHat, &[0, 2, 4, 6, 8, 10, 12, 14]),
            row(Voice::Chime, &[0, 8]),
        ];
        let audio = render(&pattern(rows, 2)).unwrap();
        let peak = audio.channels[0].iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(peak <= PATTERN_CEILING + 1e-6, "peak {peak}");
    }

    #[test]
    fn muted_and_empty_rows_add_nothing() {
        let mut muted = row(Voice::Kick, &[0]);
        muted.muted = true;
        let audio = render(&pattern(vec![muted, row(Voice::Snare, &[])], 1)).unwrap();
        assert!(audio.channels[0].iter().all(|s| *s == 0.0));
    }

    #[test]
    fn rejects_nonsense() {
        let mut p = pattern(vec![row(Voice::Kick, &[0])], 1);
        p.bpm = 0.0;
        assert!(render(&p).is_err());
        let mut p = pattern(vec![row(Voice::Kick, &[0])], 0);
        p.bars = 0;
        assert!(render(&p).is_err());
        assert!(render(&pattern(vec![], 1)).is_err());
    }

    #[test]
    fn each_step_hits_as_hard_as_its_velocity() {
        let mut snare = row(Voice::Snare, &[0, 8]);
        snare.velocities = vec![Some(1.0), None, None, None, None, None, None, None, Some(0.25)];
        let audio = render(&pattern(vec![snare], 1)).unwrap();
        let left = &audio.channels[0];
        let step = (pattern(vec![], 1).step_seconds() * PATTERN_RATE as f64) as usize;
        let loud = peak(&left[..step]);
        let soft = peak(&left[8 * step..9 * step]);
        assert!((soft / loud - 0.25).abs() < 0.02, "a quarter as loud: {soft} vs {loud}");
    }

    #[test]
    fn an_analog_row_holds_its_notes_for_their_length() {
        let p: Pattern = serde_json::from_str(
            r#"{"bpm": 120, "bars": 1, "swing": 0, "rows": [
                {"sound": {"kind": "analog", "patch": {"wave": "saw", "voices": 7, "detune": 0.5,
                  "attack": 0.001, "decay": 0, "sustain": 1, "release": 0.01, "length": 4}},
                 "steps": [true, false, false, false, false, false, false, false,
                           false, false, false, false, false, false, false, false], "note": 60}
            ]}"#,
        )
        .unwrap();
        assert!(matches!(p.rows[0].sound, RowSound::Analog { .. }));
        let audio = render(&p).unwrap();
        let left = &audio.channels[0];
        let rate = PATTERN_RATE as f64;
        // Four sixteenths at 120 BPM is half a second: sound inside, silence after.
        let level = |from: f64, to: f64| peak(&left[(from * rate) as usize..(to * rate) as usize]);
        assert!(level(0.4, 0.45) > 0.1, "still held");
        assert!(level(0.6, 1.9) < 1e-4, "released");
    }

    /// A one-bar sine bass on steps 0 and 4, the second on `second`, sliding if asked.
    fn slide_pattern(second: f32, slide: bool, sound: &str) -> Pattern {
        let json = format!(
            r#"{{"bpm": 120, "bars": 1, "swing": 0, "rows": [
                {{"sound": {sound},
                 "steps": [true,false,false,false,true,false,false,false,false,false,false,false,false,false,false,false],
                 "stepNotes": [48,null,null,null,{second}], "slides": [false,false,false,false,{slide}], "note": 48}}
            ]}}"#
        );
        serde_json::from_str(&json).unwrap()
    }

    const SINE: &str = r#"{"kind": "analog", "patch": {"wave": "sine", "attack": 0.001, "decay": 0, "sustain": 1,
        "release": 0.01, "length": 4, "glide": 0.1}}"#;

    /// Upward zero crossings per second over a stretch of the clip.
    fn pitch(samples: &[f32], from: f64, to: f64) -> f64 {
        let rate = PATTERN_RATE as f64;
        let part = &samples[(from * rate) as usize..(to * rate) as usize];
        part.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f64 / (to - from)
    }

    #[test]
    fn a_slid_step_bends_into_its_note_without_starting_again() {
        let slid = render(&slide_pattern(60.0, true, SINE)).unwrap();
        let left = &slid.channels[0];
        let rate = PATTERN_RATE as f64;
        // Step 4 is half a second in. C3 is 130.8 Hz, C4 261.6 Hz.
        assert!((pitch(left, 0.1, 0.45) - 130.8).abs() < 6.0);
        assert!((pitch(left, 0.65, 0.95) - 261.6).abs() < 6.0);
        // Partway through the glide, the pitch is between the two.
        let mid = pitch(left, 0.52, 0.58);
        assert!(mid > 150.0 && mid < 250.0, "gliding: {mid} Hz");
        // No new attack: the level never dips around the join.
        let around = &left[(0.48 * rate) as usize..(0.53 * rate) as usize];
        let quietest = around.chunks(400).map(|c| c.iter().fold(0.0f32, |m, s| m.max(s.abs()))).fold(1.0f32, f32::min);
        assert!(quietest > 0.5, "held through the slide: {quietest}");
        // The first note is held on to the end of the slid note's own length.
        assert!(peak(&left[(0.95 * rate) as usize..(0.99 * rate) as usize]) > 0.3);

        let stepped = render(&slide_pattern(60.0, false, SINE)).unwrap();
        let jump = pitch(&stepped.channels[0], 0.505, 0.55);
        assert!((jump - 261.6).abs() < 25.0, "without a slide it jumps: {jump}");
    }

    #[test]
    fn slides_only_apply_to_the_synth() {
        let synth = r#"{"kind": "synth", "voice": "piano"}"#;
        let with = render(&slide_pattern(60.0, true, synth)).unwrap();
        let without = render(&slide_pattern(60.0, false, synth)).unwrap();
        assert_eq!(with.channels, without.channels);
    }

    #[test]
    fn a_slide_on_the_first_step_just_plays() {
        let mut p = slide_pattern(60.0, false, SINE);
        p.rows[0].slides = vec![true];
        let audio = render(&p).unwrap();
        assert!(peak(&audio.channels[0][..2_000]) > 0.1);
    }

    #[test]
    fn deserialises_what_the_ui_sends() {
        let json = r#"{
            "bpm": 92, "bars": 2, "swing": 0.3,
            "rows": [
                {"id": "r1", "label": "Kick", "sound": {"kind": "synth", "voice": "kick"},
                 "steps": [true,false,false,false], "gain": 0.9, "note": 36, "choke": false},
                {"sound": {"kind": "sample", "path": "/tmp/x.wav", "name": "x.wav"},
                 "steps": [false,true]},
                {"sound": {"kind": "synth", "voice": "piano"},
                 "steps": [true,true], "note": 60, "stepNotes": [null, 64]}
            ]
        }"#;
        let p: Pattern = serde_json::from_str(json).unwrap();
        assert_eq!(p.rows.len(), 3);
        assert!(matches!(p.rows[0].sound, RowSound::Synth { voice: Voice::Kick }));
        assert!(matches!(p.rows[1].sound, RowSound::Sample { .. }));
        assert_eq!(p.rows[1].note, 60.0);
        assert_eq!(p.rows[2].step_notes, vec![None, Some(64.0)]);
    }

    /// A row `bars` long with one hit at the start of each bar, on the given notes.
    fn melody(notes: &[f32]) -> PatternRow {
        let mut r = row(Voice::Marimba, &[]);
        r.gain = 0.3;
        r.steps = vec![false; STEPS_PER_BAR * notes.len()];
        r.step_notes = vec![None; r.steps.len()];
        for (bar, note) in notes.iter().enumerate() {
            r.steps[bar * STEPS_PER_BAR] = true;
            r.step_notes[bar * STEPS_PER_BAR] = Some(*note);
        }
        r
    }

    fn bar_frames() -> usize {
        (4.0 * 60.0 / 90.0 * PATTERN_RATE as f64).round() as usize
    }

    fn worst_difference(a: &[f32], b: &[f32]) -> f32 {
        a.iter().zip(b).fold(0.0f32, |m, (x, y)| m.max((x - y).abs()))
    }

    #[test]
    fn length_is_set_by_bars_not_by_the_longest_row() {
        let audio = render(&pattern(vec![row(Voice::Kick, &[0]), melody(&[57.0, 60.0, 64.0, 67.0])], 2)).unwrap();
        assert_eq!(audio.frame_count(), 2 * bar_frames());
    }

    #[test]
    fn a_long_row_changes_its_tune_while_a_short_row_repeats() {
        // A four-bar melody over a one-bar beat...
        let mut beat = row(Voice::Kick, &[0, 8]);
        beat.gain = 0.3;
        let notes = [57.0, 60.0, 64.0, 67.0];
        let whole = render(&pattern(vec![beat.clone(), melody(&notes)], 4)).unwrap();

        // ...is the same as a four-bar beat with each bar's note on a row of its own.
        let mut long_beat = beat.clone();
        long_beat.steps = beat.steps.repeat(4);
        let mut rows = vec![long_beat];
        for (n, note) in notes.iter().enumerate() {
            let mut only = melody(&[0.0; 4]);
            only.steps = vec![false; 4 * STEPS_PER_BAR];
            only.step_notes = vec![None; 4 * STEPS_PER_BAR];
            only.steps[n * STEPS_PER_BAR] = true;
            only.note = *note;
            rows.push(only);
        }
        let apart = render(&pattern(rows, 4)).unwrap();
        assert!(worst_difference(&whole.channels[0], &apart.channels[0]) < 1e-5);

        // And the bars really do differ.
        let bar = bar_frames();
        let first = &whole.channels[0][..4000];
        let second = &whole.channels[0][bar..bar + 4000];
        assert!(worst_difference(first, second) > 1e-3);
    }

    #[test]
    fn a_row_shorter_than_the_clip_loops() {
        let two_bars = render(&pattern(vec![melody(&[57.0, 64.0])], 4)).unwrap();
        let bar = bar_frames();
        let (a, b) = (&two_bars.channels[0][..2 * bar], &two_bars.channels[0][2 * bar..]);
        assert!(worst_difference(&a[bar / 2..], &b[bar / 2..]) < 1e-5);
    }

    #[test]
    fn rows_are_at_most_eight_bars() {
        let mut r = row(Voice::Piano, &[0]);
        r.steps = vec![false; MAX_ROW_BARS * STEPS_PER_BAR];
        r.steps[0] = true;
        assert!(pattern(vec![r.clone()], 8).validate().is_ok());
        r.steps.push(false);
        assert!(pattern(vec![r.clone()], 8).validate().is_err());

        // Eight bars of thirty-seconds is twice the steps.
        r.division = Division::ThirtySecond;
        r.steps = vec![false; MAX_ROW_BARS * 32];
        r.steps[0] = true;
        assert!(pattern(vec![r.clone()], 8).validate().is_ok());
        r.steps.push(false);
        assert!(pattern(vec![r], 8).validate().is_err());
    }

    /// Where each hit of a one-row pattern starts, in frames.
    fn onsets(r: PatternRow, bars: u32) -> Vec<usize> {
        let audio = render(&pattern(vec![r], bars)).unwrap();
        let left = &audio.channels[0];
        let mut found = Vec::new();
        let mut quiet = 0usize;
        for (i, s) in left.iter().enumerate() {
            if s.abs() > 1e-3 {
                if quiet > 200 || found.is_empty() {
                    found.push(i);
                }
                quiet = 0;
            } else {
                quiet += 1;
            }
        }
        found
    }

    fn grid_row(division: Division, on: &[usize]) -> PatternRow {
        let mut r = row(Voice::ClosedHat, &[]);
        r.division = division;
        r.steps = vec![false; division.steps_per_bar()];
        for &i in on {
            r.steps[i] = true;
        }
        r
    }

    #[test]
    fn a_slice_plays_its_own_stretch_of_the_loop_with_soft_edges() {
        // Four quarter-second stretches at different levels, at 22.05 kHz.
        let rate = 22_050u32;
        let quarter = rate as usize / 4;
        let channel: Vec<f32> = (0..4 * quarter).map(|i| 0.1 * (1 + i / quarter) as f32).collect();
        let audio = DecodedAudio {
            channels: vec![channel],
            sample_rate: rate,
            codec: "test".into(),
            bits_per_sample: None,
        };
        let slices = [0.0, 0.25, 0.5, 0.75];

        let third = slice_hit(&audio, &slices, 2.0);
        // Resampled to the pattern rate: a quarter second there too.
        assert!((third.frames() as i64 - PATTERN_RATE as i64 / 4).abs() <= 2);
        assert!((third.left[third.frames() / 2] - 0.3).abs() < 1e-4);
        assert_eq!(third.left, third.right, "mono plays on both sides");
        assert!(third.left[0].abs() < 0.01, "fades in");
        assert!(third.left[third.frames() - 1].abs() < 0.01, "fades out");

        // The last slice runs to the end of the file.
        let last = slice_hit(&audio, &slices, 3.0);
        assert!((last.left[last.frames() / 2] - 0.4).abs() < 1e-4);
        // A slice that isn't there is silent.
        assert_eq!(slice_hit(&audio, &slices, 7.0).frames(), 0);
        assert_eq!(slice_hit(&audio, &slices, -1.0).frames(), 0);
    }

    #[test]
    fn a_chop_pattern_from_the_ui_plays_its_slices_in_the_order_its_steps_ask() {
        // A one-second loop in four stretches at 0.1, 0.2, 0.3 and 0.4.
        let rate = 44_100u32;
        let quarter = rate as usize / 4;
        let channel: Vec<f32> = (0..4 * quarter).map(|i| 0.1 * (1 + i / quarter) as f32).collect();
        let path = std::env::temp_dir().join(format!("zwave-chop-{}.wav", std::process::id()));
        crate::audio::export::write_wav(&path, &[channel.clone(), channel], rate, crate::audio::export::BitDepth::Float32)
            .unwrap();

        // At 60 BPM a sixteenth is a quarter second: slice 3 first, then slice 0.
        let json = format!(
            r#"{{"bpm": 60, "bars": 1, "swing": 0, "rows": [{{
                "sound": {{"kind": "sample", "path": {path:?}, "name": "loop", "slices": [0, 0.25, 0.5, 0.75]}},
                "steps": [true, true, false, false, false, false, false, false, false, false, false, false, false, false, false, false],
                "stepNotes": [3, 0], "gain": 1, "note": 0, "choke": true, "muted": false
            }}]}}"#,
            path = path.to_string_lossy()
        );
        let pattern: Pattern = serde_json::from_str(&json).unwrap();
        let audio = render(&pattern).unwrap();
        std::fs::remove_file(&path).ok();

        let left = &audio.channels[0];
        let step = PATTERN_RATE as usize / 4;
        assert!((left[step / 2] - 0.4).abs() < 1e-3, "slice 4 plays first: {}", left[step / 2]);
        assert!((left[step + step / 2] - 0.1).abs() < 1e-3, "then slice 1: {}", left[step + step / 2]);
        assert!(left[3 * step].abs() < 1e-6, "and nothing after");
    }

    #[test]
    fn chopped_loops_need_their_slices_in_order() {
        let chop = |slices: Vec<f64>| {
            let mut r = row(Voice::Kick, &[0]);
            r.sound = RowSound::Sample { path: "loop.wav".into(), name: "loop".into(), slices };
            pattern(vec![r], 1).validate()
        };
        assert!(chop(vec![0.0, 0.5, 1.0]).is_ok());
        assert!(chop(vec![0.0, 0.5, 0.5]).is_err());
        assert!(chop(vec![0.5, 0.2]).is_err());
        assert!(chop(vec![f64::NAN]).is_err());
        assert!(chop((0..65).map(|i| i as f64).collect()).is_err());
    }

    #[test]
    fn thirty_seconds_and_triplets_land_on_their_own_grids() {
        let beat = 60.0 / 90.0 * PATTERN_RATE as f64;
        let at = |fraction: f64| (beat * fraction).round() as usize;
        let near = |got: &[usize], want: &[usize]| {
            got.len() == want.len() && got.iter().zip(want).all(|(g, w)| g.abs_diff(*w) <= 2)
        };

        let thirty_seconds = onsets(grid_row(Division::ThirtySecond, &[1, 3, 8]), 1);
        assert!(near(&thirty_seconds, &[at(0.125), at(0.375), at(1.0)]), "{thirty_seconds:?}");

        let eighth_triplets = onsets(grid_row(Division::EighthTriplet, &[0, 1, 2, 4]), 1);
        assert!(near(&eighth_triplets, &[0, at(1.0 / 3.0), at(2.0 / 3.0), at(4.0 / 3.0)]), "{eighth_triplets:?}");

        let sixteenth_triplets = onsets(grid_row(Division::SixteenthTriplet, &[5, 7]), 1);
        assert!(near(&sixteenth_triplets, &[at(5.0 / 6.0), at(7.0 / 6.0)]), "{sixteenth_triplets:?}");

        // A one-bar triplet row loops every bar of a longer pattern.
        let looped = onsets(grid_row(Division::EighthTriplet, &[2]), 2);
        assert!(near(&looped, &[at(2.0 / 3.0), at(4.0 + 2.0 / 3.0)]), "{looped:?}");
    }

    #[test]
    fn swing_bends_thirty_seconds_in_order_and_leaves_triplets_alone() {
        let swung = |r: PatternRow| {
            let mut p = pattern(vec![r], 1);
            p.swing = 1.0;
            let audio = render(&p).unwrap();
            first_onset(&audio.channels[0])
        };
        let sixteenth = 60.0 / 90.0 / 4.0 * PATTERN_RATE as f64;
        // Full swing puts the off-beat sixteenth a third of the way late
        // (half a step), and the thirty-seconds either side follow in order.
        let before = swung(grid_row(Division::ThirtySecond, &[1])) as f64;
        let middle = swung(grid_row(Division::ThirtySecond, &[2])) as f64;
        let after = swung(grid_row(Division::ThirtySecond, &[3])) as f64;
        assert!((middle - sixteenth * 1.5).abs() < 3.0, "middle {middle}");
        assert!((before - sixteenth * 0.75).abs() < 3.0, "before {before}");
        assert!((after - sixteenth * 1.75).abs() < 3.0, "after {after}");
        assert!(before < middle && middle < after);

        let triplet = swung(grid_row(Division::EighthTriplet, &[1])) as f64;
        assert!((triplet - sixteenth * 4.0 / 3.0).abs() < 3.0, "triplet {triplet}");
    }

    #[test]
    fn each_step_plays_its_own_note() {
        let quiet = |mut r: PatternRow| {
            r.gain = 0.3;
            r
        };
        let mut melody = quiet(row(Voice::Marimba, &[0, 8]));
        melody.note = 57.0;
        melody.step_notes = vec![None; 16];
        melody.step_notes[8] = Some(69.0);

        let mut first = quiet(row(Voice::Marimba, &[0]));
        first.note = 57.0;
        let mut second = quiet(row(Voice::Marimba, &[8]));
        second.note = 69.0;

        let both = render(&pattern(vec![melody], 1)).unwrap();
        let apart = render(&pattern(vec![first, second], 1)).unwrap();
        let worst = both.channels[0]
            .iter()
            .zip(&apart.channels[0])
            .fold(0.0f32, |m, (a, b)| m.max((a - b).abs()));
        assert!(worst < 1e-5, "differs by {worst}");
    }
}
