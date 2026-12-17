//! Playback: one output stream that mixes every loaded track at a shared
//! playhead, so all files play in parallel and stay in sync.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use arc_swap::{ArcSwap, ArcSwapOption};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use super::decode::DecodedAudio;
use super::fx::{FxState, TrackFx};
use super::loudness::{LiveMeter, MeterShared};
use super::master::{Limiter, MasterBus};

/// Length of the fade applied when starting and stopping, in seconds.
/// Without it, cutting the signal mid-cycle is audible as a click.
const RAMP_SECONDS: f32 = 0.008;
/// The dip either side of a loop's join, so jumping back doesn't click.
const LOOP_FADE_SECONDS: f64 = 0.003;
/// A loop shorter than this is ignored.
const MIN_LOOP_SECONDS: f64 = 0.05;

pub struct Track {
    pub audio: Arc<DecodedAudio>,
    pub gain: f32,
    pub muted: bool,
    /// Where the track starts on the session timeline, in seconds.
    pub offset_secs: f64,
    /// Which clip this is, so its effect tails survive the mix being re-sent.
    pub id: u64,
    /// Reverb, delay, wet and dry; None plays the track as it is.
    pub fx: Option<TrackFx>,
    /// The effects' running state, filled in by `Mixer::set_tracks`.
    fx_state: Option<Arc<Mutex<FxState>>>,
}

impl Track {
    pub fn new(audio: Arc<DecodedAudio>, gain: f32, muted: bool, offset_secs: f64) -> Self {
        Self {
            audio,
            gain,
            muted,
            offset_secs,
            id: 0,
            fx: None,
            fx_state: None,
        }
    }

    pub fn with_fx(mut self, id: u64, fx: Option<TrackFx>) -> Self {
        self.id = id;
        self.fx = fx.map(TrackFx::sanitized).filter(TrackFx::is_active);
        self
    }

    /// Where the track ends on the session timeline, in seconds, including
    /// any reverb or echoes ringing on past its last sound.
    pub fn end_secs(&self) -> f64 {
        let tail = self.fx.as_ref().map(|fx| fx.tail_secs()).unwrap_or(0.0);
        self.offset_secs + self.audio.duration_secs() + tail
    }
}

/// A tune being auditioned from the quick-tunes panel. It plays alongside the
/// session rather than through it, with a playhead of its own.
pub struct Preview {
    pub name: String,
    pub audio: Arc<DecodedAudio>,
}

/// Everything the audio callback reads. Lock-free by design: the callback must
/// never wait on the UI thread.
#[derive(Default)]
pub struct Mixer {
    tracks: ArcSwap<Vec<Track>>,
    playing: AtomicBool,
    /// Playhead in seconds, as `f64::to_bits`.
    position_bits: AtomicU64,
    /// Latest track end in seconds, as `f64::to_bits`.
    duration_bits: AtomicU64,
    /// Where playback stops short of the end, in seconds, as `f64::to_bits`;
    /// zero bits (0.0) means it runs to the end. Set to play just a selection.
    stop_bits: AtomicU64,
    /// Gain and limiter on the summed output. Unity and off by default.
    master: ArcSwap<MasterBus>,
    /// A beat pattern looping on its own while it is edited (beat mode). It
    /// runs through the master bus, unlike the quick-tunes preview below.
    pattern_loop: ArcSwapOption<DecodedAudio>,
    /// Read position inside the pattern loop, in source frames, as `f64::to_bits`.
    pattern_loop_pos_bits: AtomicU64,
    preview: ArcSwapOption<Preview>,
    preview_playing: AtomicBool,
    /// Preview playhead in seconds, as `f64::to_bits`.
    preview_position_bits: AtomicU64,
    /// The output device's rate, so effect lines are sized before playback.
    output_rate: AtomicU32,
    /// Bumped on every seek and play, telling effect tails from the old spot
    /// to fall silent rather than ring on somewhere they don't belong.
    fx_epoch: AtomicU64,
    /// A stretch of the session that playback goes round and round, in
    /// seconds as `f64::to_bits`; an end of zero bits means no loop.
    loop_start_bits: AtomicU64,
    loop_end_bits: AtomicU64,
    /// Loudness of what is heard, measured in the callback.
    pub meter: MeterShared,
}

impl Mixer {
    pub fn set_tracks(&self, mut tracks: Vec<Track>) {
        // A track keeps its effect state across updates, so moving a slider
        // doesn't cut off a tail that is still ringing.
        let old = self.tracks.load();
        let rate = match self.output_rate.load(Ordering::Relaxed) {
            0 => 48_000.0,
            rate => rate as f64,
        };
        for track in tracks.iter_mut() {
            if track.fx.is_none() {
                continue;
            }
            let kept = old
                .iter()
                .find(|o| o.id == track.id && o.fx_state.is_some())
                .and_then(|o| o.fx_state.clone());
            track.fx_state =
                Some(kept.unwrap_or_else(|| Arc::new(Mutex::new(FxState::new(rate)))));
        }

        let duration = tracks
            .iter()
            .map(Track::end_secs)
            .fold(0.0f64, f64::max);
        self.duration_bits.store(duration.to_bits(), Ordering::Relaxed);
        self.tracks.store(Arc::new(tracks));

        // A shorter session must not leave the playhead stranded past the end.
        if self.position() > duration {
            self.seek(duration);
        }
    }

    pub fn play(&self) {
        // Restarting from the very end is more useful than playing silence.
        if self.position() >= self.duration() - 1e-6 {
            self.seek(0.0);
        }
        self.stop_bits.store(0, Ordering::Relaxed);
        self.fx_epoch.fetch_add(1, Ordering::Relaxed);
        self.playing.store(true, Ordering::Relaxed);
    }

    /// Plays from the playhead and stops at `until`, as when playing a selection.
    pub fn play_until(&self, until: f64) {
        if !until.is_finite() || until <= self.position() {
            return self.play();
        }
        self.stop_bits.store(until.to_bits(), Ordering::Relaxed);
        self.fx_epoch.fetch_add(1, Ordering::Relaxed);
        self.playing.store(true, Ordering::Relaxed);
    }

    /// Sets the stretch playback loops round, or None to play straight on.
    /// The playhead jumps back only when it reaches the end from inside the
    /// loop, so playing from past it runs on as usual.
    pub fn set_loop(&self, region: Option<(f64, f64)>) {
        let (start, end) = match region {
            Some((start, end)) if start.is_finite() && end.is_finite() && end - start.max(0.0) >= MIN_LOOP_SECONDS => {
                (start.max(0.0), end)
            }
            _ => (0.0, 0.0),
        };
        // The end goes last, so a half-written region is never read as a loop.
        self.loop_end_bits.store(0, Ordering::Relaxed);
        self.loop_start_bits.store(start.to_bits(), Ordering::Relaxed);
        self.loop_end_bits.store(end.to_bits(), Ordering::Relaxed);
    }

    /// The loop as playback will use it: cut to the session's end, or None.
    pub fn loop_region(&self) -> Option<(f64, f64)> {
        let end = f64::from_bits(self.loop_end_bits.load(Ordering::Relaxed));
        if end <= 0.0 {
            return None;
        }
        let start = f64::from_bits(self.loop_start_bits.load(Ordering::Relaxed));
        let end = end.min(self.duration());
        (end - start >= MIN_LOOP_SECONDS).then_some((start, end))
    }

    pub fn set_master(&self, master: MasterBus) {
        self.master.store(Arc::new(master.sanitized()));
    }

    pub fn master(&self) -> MasterBus {
        **self.master.load()
    }

    /// Starts looping `audio` on its own, or swaps the loop for a new one.
    /// Swapping keeps the read position, so editing a pattern while it plays
    /// does not restart it.
    pub fn set_pattern_loop(&self, audio: Option<Arc<DecodedAudio>>) {
        if audio.is_none() {
            self.pattern_loop_pos_bits.store(0f64.to_bits(), Ordering::Relaxed);
        }
        self.pattern_loop.store(audio);
    }

    pub fn is_pattern_looping(&self) -> bool {
        self.pattern_loop.load().is_some()
    }

    pub fn pause(&self) {
        self.playing.store(false, Ordering::Relaxed);
        self.stop_bits.store(0, Ordering::Relaxed);
    }

    /// Moves the playhead. It may land past the current end: an edit can seek
    /// ahead of the mix that makes the session long enough, and `set_tracks`
    /// pulls it back if that mix never comes.
    pub fn seek(&self, seconds: f64) {
        let clamped = if seconds.is_finite() { seconds.max(0.0) } else { 0.0 };
        self.position_bits.store(clamped.to_bits(), Ordering::Relaxed);
        // Jumping elsewhere lets playback run on rather than stop at a selection's end.
        self.stop_bits.store(0, Ordering::Relaxed);
        self.fx_epoch.fetch_add(1, Ordering::Relaxed);
        // Measuring from somewhere new starts the integrated reading over.
        self.meter.reset();
    }

    /// Tells the mixer the output device's rate, so effects are sized for it.
    pub fn set_output_rate(&self, rate: u32) {
        self.output_rate.store(rate, Ordering::Relaxed);
    }

    pub fn is_playing(&self) -> bool {
        self.playing.load(Ordering::Relaxed)
    }

    pub fn position(&self) -> f64 {
        f64::from_bits(self.position_bits.load(Ordering::Relaxed))
    }

    pub fn duration(&self) -> f64 {
        f64::from_bits(self.duration_bits.load(Ordering::Relaxed))
    }

    /// Loads a tune into the preview slot and starts it from the top.
    pub fn start_preview(&self, preview: Preview) {
        self.preview_playing.store(false, Ordering::Relaxed);
        self.preview_position_bits.store(0f64.to_bits(), Ordering::Relaxed);
        self.preview.store(Some(Arc::new(preview)));
        self.preview_playing.store(true, Ordering::Relaxed);
    }

    /// Resumes the loaded preview. Returns false if nothing is loaded.
    pub fn resume_preview(&self) -> bool {
        let loaded = self.preview.load().is_some();
        if loaded {
            self.preview_playing.store(true, Ordering::Relaxed);
        }
        loaded
    }

    pub fn pause_preview(&self) {
        self.preview_playing.store(false, Ordering::Relaxed);
    }

    /// Unloads the preview, releasing its audio.
    pub fn clear_preview(&self) {
        self.preview_playing.store(false, Ordering::Relaxed);
        self.preview.store(None);
        self.preview_position_bits.store(0f64.to_bits(), Ordering::Relaxed);
    }

    /// The loaded preview's name, if any.
    pub fn preview_name(&self) -> Option<String> {
        self.preview.load().as_ref().map(|preview| preview.name.clone())
    }

    pub fn preview_duration(&self) -> f64 {
        self.preview
            .load()
            .as_ref()
            .map_or(0.0, |preview| preview.audio.duration_secs())
    }

    pub fn is_preview_playing(&self) -> bool {
        self.preview_playing.load(Ordering::Relaxed)
    }

    pub fn preview_position(&self) -> f64 {
        f64::from_bits(self.preview_position_bits.load(Ordering::Relaxed))
    }

    /// Adds the preview on top of what `fill` wrote. Called from the audio
    /// thread, straight after `fill`, with a fade level of its own.
    pub fn fill_preview(&self, data: &mut [f32], out_channels: usize, rate: f64, ramp: &mut f32) {
        let playing = self.preview_playing.load(Ordering::Relaxed);
        if !playing && *ramp <= 0.0 {
            return;
        }
        let guard = self.preview.load();
        let Some(preview) = guard.as_ref() else {
            *ramp = 0.0;
            return;
        };

        let target = if playing { 1.0f32 } else { 0.0f32 };
        let ramp_step = 1.0 / (RAMP_SECONDS * rate as f32).max(1.0);
        let audio = &preview.audio;
        let duration = audio.duration_secs();
        let mut position = self.preview_position();
        let delta = 1.0 / rate;

        for frame in data.chunks_mut(out_channels.max(1)) {
            *ramp = if *ramp < target {
                (*ramp + ramp_step).min(target)
            } else {
                (*ramp - ramp_step).max(target)
            };

            let source_pos = position * audio.sample_rate as f64;
            let channels = &audio.channels;
            let left = channels.first().map_or(0.0, |c| sample_at(c, source_pos)) * *ramp;
            let right = if channels.len() > 1 {
                sample_at(&channels[1], source_pos) * *ramp
            } else {
                left
            };

            match out_channels {
                0 => {}
                1 => frame[0] = clip(frame[0] + (left + right) * 0.5),
                _ => {
                    frame[0] = clip(frame[0] + left);
                    frame[1] = clip(frame[1] + right);
                }
            }

            if playing {
                position += delta;
            }
        }

        // A finished preview rewinds, so pressing play again starts it over.
        if playing && position >= duration {
            position = 0.0;
            *ramp = 0.0;
            self.preview_playing.store(false, Ordering::Relaxed);
        }
        self.preview_position_bits.store(position.to_bits(), Ordering::Relaxed);
    }

    /// Writes one buffer of interleaved output. Called from the audio thread.
    ///
    /// `ramp` carries the fade level between calls, so a fade started in one
    /// buffer finishes in the next.
    pub fn fill(&self, data: &mut [f32], out_channels: usize, rate: f64, ramp: &mut f32) {
        let mut limiter = Limiter::new(rate);
        self.fill_with(data, out_channels, rate, ramp, &mut limiter, None);
    }

    /// `fill`, with the limiter's state carried between calls by the caller.
    pub fn fill_with(
        &self,
        data: &mut [f32],
        out_channels: usize,
        rate: f64,
        ramp: &mut f32,
        limiter: &mut Limiter,
        mut meter: Option<&mut LiveMeter>,
    ) {
        let tracks = self.tracks.load();
        let master = **self.master.load();
        let pattern_loop = self.pattern_loop.load_full();
        let mut playing = self.playing.load(Ordering::Relaxed);
        let mut target = if playing { 1.0f32 } else { 0.0f32 };
        let ramp_step = 1.0 / (RAMP_SECONDS * rate as f32).max(1.0);
        if let Some(meter) = meter.as_mut() {
            // Only what plays counts towards the integrated reading.
            meter.begin(&self.meter, rate, playing || pattern_loop.is_some());
        }

        // Fully stopped, fully faded and nothing auditioning: nothing to mix.
        if !playing && *ramp <= 0.0 && pattern_loop.is_none() {
            data.fill(0.0);
            if let Some(meter) = meter.as_mut() {
                meter.push_silence(&self.meter, data.len() / out_channels.max(1));
            }
            return;
        }

        let mut loop_pos = f64::from_bits(self.pattern_loop_pos_bits.load(Ordering::Relaxed));
        let loop_step = pattern_loop
            .as_ref()
            .map(|audio| audio.sample_rate as f64 / rate)
            .unwrap_or(0.0);

        let duration = self.duration();
        let stop = match f64::from_bits(self.stop_bits.load(Ordering::Relaxed)) {
            until if until > 0.0 => until.min(duration),
            _ => duration,
        };
        let mut position = self.position();
        let delta = 1.0 / rate;
        let epoch = self.fx_epoch.load(Ordering::Relaxed);
        let looping = self.loop_region();

        for frame in data.chunks_mut(out_channels.max(1)) {
            // Stopping mid-buffer fades out from the very frame playback ends on.
            if playing && position >= stop {
                position = stop;
                playing = false;
                target = 0.0;
                self.playing.store(false, Ordering::Relaxed);
                self.stop_bits.store(0, Ordering::Relaxed);
            }

            *ramp = if *ramp < target {
                (*ramp + ramp_step).min(target)
            } else {
                (*ramp - ramp_step).max(target)
            };

            let mut left = 0.0f32;
            let mut right = 0.0f32;

            for track in tracks.iter() {
                if track.muted || track.gain <= 0.0 {
                    continue;
                }
                // Before its offset a track reads a negative position, which is silence.
                let source_pos = (position - track.offset_secs) * track.audio.sample_rate as f64;
                let channels = &track.audio.channels;
                let l = sample_at(&channels[0], source_pos);
                // A mono track feeds both sides; extra channels are ignored for now.
                let r = if channels.len() > 1 {
                    sample_at(&channels[1], source_pos)
                } else {
                    l
                };
                let (l, r) = (l * track.gain, r * track.gain);
                // Only the audio thread locks the effect state, so this never waits.
                let fx_state = track.fx_state.as_ref().and_then(|state| state.try_lock().ok());
                let (l, r) = match (track.fx.as_ref(), fx_state) {
                    (Some(fx), Some(mut state)) => {
                        if state.rate() != rate {
                            *state = FxState::new(rate);
                        }
                        if state.epoch != epoch {
                            state.clear();
                            state.epoch = epoch;
                        }
                        state.process(fx, l, r, position, position - track.offset_secs)
                    }
                    _ => (l, r),
                };
                left += l;
                right += r;
            }

            // Dips to nothing at the loop's join and straight back up.
            let join = match looping {
                Some((start, end)) if position >= start && position < end => {
                    ((position - start).min(end - position) / LOOP_FADE_SECONDS).min(1.0) as f32
                }
                _ => 1.0,
            };
            left *= *ramp * join;
            right *= *ramp * join;

            if let Some(audio) = pattern_loop.as_ref() {
                let frames = audio.frame_count() as f64;
                if frames > 0.0 {
                    if loop_pos >= frames {
                        loop_pos %= frames;
                    }
                    let l = sample_at(&audio.channels[0], loop_pos);
                    let r = if audio.channels.len() > 1 {
                        sample_at(&audio.channels[1], loop_pos)
                    } else {
                        l
                    };
                    left += l;
                    right += r;
                    loop_pos += loop_step;
                }
            }

            let (left, right) = master.apply(left, right, limiter);
            if let Some(meter) = meter.as_mut() {
                meter.push(&self.meter, left, right);
            }

            match out_channels {
                0 => {}
                1 => frame[0] = clip((left + right) * 0.5),
                _ => {
                    frame[0] = clip(left);
                    frame[1] = clip(right);
                    for extra in frame.iter_mut().skip(2) {
                        *extra = 0.0;
                    }
                }
            }

            if playing {
                let before = position;
                position += delta;
                if let Some((start, end)) = looping {
                    if before < end && position >= end && before >= start - delta {
                        position = start + (position - end);
                    }
                }
            }
        }

        if pattern_loop.is_some() {
            self.pattern_loop_pos_bits
                .store(loop_pos.to_bits(), Ordering::Relaxed);
        }

        if playing && position >= stop {
            position = stop;
            self.playing.store(false, Ordering::Relaxed);
            self.stop_bits.store(0, Ordering::Relaxed);
        }
        self.position_bits.store(position.to_bits(), Ordering::Relaxed);
    }
}

/// Linearly interpolated read, which also resamples tracks whose rate differs
/// from the output device's. Shared with offline rendering so that an export
/// sounds like what was played.
pub fn sample_at(samples: &[f32], position: f64) -> f32 {
    if position < 0.0 {
        return 0.0;
    }
    let index = position.floor() as usize;
    if index + 1 >= samples.len() {
        return samples.get(index).copied().unwrap_or(0.0);
    }
    let fraction = (position - index as f64) as f32;
    samples[index] * (1.0 - fraction) + samples[index + 1] * fraction
}

fn clip(value: f32) -> f32 {
    value.clamp(-1.0, 1.0)
}

/// Owns the output stream. The stream itself is not `Send` on every platform,
/// so it lives on its own thread and is driven purely through `Mixer`.
pub struct AudioEngine {
    pub mixer: Arc<Mixer>,
    status: Arc<Mutex<EngineStatus>>,
}

#[derive(Clone, Default)]
pub struct EngineStatus {
    pub ready: bool,
    pub error: Option<String>,
    pub sample_rate: u32,
}

impl AudioEngine {
    pub fn new() -> Self {
        let mixer = Arc::new(Mixer::default());
        let status = Arc::new(Mutex::new(EngineStatus::default()));

        {
            let mixer = Arc::clone(&mixer);
            let status = Arc::clone(&status);
            std::thread::Builder::new()
                .name("zwave-audio".into())
                .spawn(move || match start_stream(mixer) {
                    Ok((stream, rate)) => {
                        *status.lock().unwrap() = EngineStatus {
                            ready: true,
                            error: None,
                            sample_rate: rate,
                        };
                        // The stream stops the moment it is dropped, so this
                        // thread must outlive playback.
                        std::thread::park();
                        drop(stream);
                    }
                    Err(err) => {
                        *status.lock().unwrap() = EngineStatus {
                            ready: false,
                            error: Some(err),
                            sample_rate: 0,
                        };
                    }
                })
                .expect("failed to spawn audio thread");
        }

        Self { mixer, status }
    }

    pub fn status(&self) -> EngineStatus {
        self.status.lock().unwrap().clone()
    }
}

impl Default for AudioEngine {
    fn default() -> Self {
        Self::new()
    }
}

fn start_stream(mixer: Arc<Mixer>) -> Result<(cpal::Stream, u32), String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| "no audio output device found".to_string())?;
    let config = device
        .default_output_config()
        .map_err(|e| format!("could not read output device config: {e}"))?;

    let sample_rate = config.sample_rate();
    mixer.set_output_rate(sample_rate);
    let channels = config.channels() as usize;
    let sample_format = config.sample_format();
    let stream_config: cpal::StreamConfig = config.into();

    let on_error = |err| eprintln!("audio output error: {err}");
    let mut ramp = 0.0f32;
    let mut limiter = Limiter::new(sample_rate as f64);
    let mut meter = LiveMeter::new(sample_rate as f64);
    let mut preview_ramp = 0.0f32;

    let stream = match sample_format {
        cpal::SampleFormat::F32 => device.build_output_stream(
            stream_config,
            move |data: &mut [f32], _| {
                mixer.fill_with(data, channels, sample_rate as f64, &mut ramp, &mut limiter, Some(&mut meter));
                mixer.fill_preview(data, channels, sample_rate as f64, &mut preview_ramp);
            },
            on_error,
            None,
        ),
        cpal::SampleFormat::I16 => {
            let mut scratch: Vec<f32> = Vec::new();
            device.build_output_stream(
                stream_config,
                move |data: &mut [i16], _| {
                    scratch.resize(data.len(), 0.0);
                    mixer.fill_with(
                        &mut scratch,
                        channels,
                        sample_rate as f64,
                        &mut ramp,
                        &mut limiter,
                        Some(&mut meter),
                    );
                    mixer.fill_preview(&mut scratch, channels, sample_rate as f64, &mut preview_ramp);
                    for (out, value) in data.iter_mut().zip(scratch.iter()) {
                        *out = (value * i16::MAX as f32) as i16;
                    }
                },
                on_error,
                None,
            )
        }
        other => return Err(format!("unsupported output sample format: {other:?}")),
    }
    .map_err(|e| format!("could not open audio output: {e}"))?;

    stream
        .play()
        .map_err(|e| format!("could not start audio output: {e}"))?;

    Ok((stream, sample_rate))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn constant_track(value: f32, frames: usize, rate: u32, gain: f32) -> Track {
        Track {
            audio: Arc::new(DecodedAudio {
                channels: vec![vec![value; frames], vec![value; frames]],
                sample_rate: rate,
                codec: "test".into(),
                bits_per_sample: None,
            }),
            gain,
            muted: false,
            id: 0,
            fx: None,
            fx_state: None,
            offset_secs: 0.0,
        }
    }

    /// Plays `seconds` of the mixer at 1 kHz, returning the left output.
    fn run(mixer: &Mixer, seconds: f64) -> Vec<f32> {
        let mut ramp = 1.0;
        let mut data = vec![0.0f32; (seconds * 1000.0).round() as usize * 2];
        mixer.fill(&mut data, 2, 1000.0, &mut ramp);
        data.chunks(2).map(|f| f[0]).collect()
    }

    #[test]
    fn the_meter_hears_the_output_and_starts_over_on_a_seek() {
        let rate = 48_000.0;
        let mixer = Mixer::default();
        // A -20 dBFS 1 kHz tone on both sides.
        let tone: Vec<f32> = (0..480_000)
            .map(|i| 0.1 * (std::f64::consts::TAU * 1_000.0 * i as f64 / rate).sin() as f32)
            .collect();
        let mut track = constant_track(0.0, 0, 48_000, 1.0);
        track.audio = Arc::new(DecodedAudio {
            channels: vec![tone.clone(), tone],
            sample_rate: 48_000,
            codec: "test".into(),
            bits_per_sample: None,
        });
        mixer.set_tracks(vec![track]);
        mixer.play();

        let (mut ramp, mut limiter, mut meter) = (1.0, Limiter::new(rate), LiveMeter::new(rate));
        let mut buffer = vec![0.0f32; 1_024];
        for _ in 0..(48_000 * 4 / 512) {
            mixer.fill_with(&mut buffer, 2, rate, &mut ramp, &mut limiter, Some(&mut meter));
        }
        let reading = mixer.meter.reading();
        assert!((reading.integrated.unwrap() - (-20.0)).abs() < 0.2, "{reading:?}");
        assert!((reading.short_term.unwrap() - (-20.0)).abs() < 0.2);

        mixer.seek(1.0);
        mixer.fill_with(&mut buffer, 2, rate, &mut ramp, &mut limiter, Some(&mut meter));
        let fresh = mixer.meter.reading();
        assert_eq!(fresh.integrated, None);
        assert!(fresh.seconds < 0.02);
    }

    #[test]
    fn a_loop_goes_round_and_round() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![constant_track(0.5, 10_000, 1000, 1.0)]);
        mixer.set_loop(Some((1.0, 2.0)));
        mixer.seek(1.5);
        mixer.play();
        run(&mixer, 2.25);
        // 1.5 → 2.0, back to 1.0, round once more, then a quarter past.
        assert!((mixer.position() - 1.75).abs() < 1e-6, "{}", mixer.position());
        assert!(mixer.is_playing());
    }

    #[test]
    fn the_join_dips_instead_of_clicking() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![constant_track(0.5, 10_000, 1000, 1.0)]);
        mixer.set_loop(Some((1.0, 2.0)));
        mixer.seek(1.9);
        mixer.play();
        let out = run(&mixer, 0.2);
        // The last frame before the end and the first after the start are quiet.
        assert!(out[99] < 0.25, "fading out: {}", out[99]);
        assert!(out[100] < 0.25, "fading back in: {}", out[100]);
        assert!((out[50] - 0.5).abs() < 1e-6 && (out[150] - 0.5).abs() < 1e-6);
    }

    #[test]
    fn playing_from_past_the_loop_runs_on() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![constant_track(0.5, 10_000, 1000, 1.0)]);
        mixer.set_loop(Some((1.0, 2.0)));
        mixer.seek(3.0);
        mixer.play();
        run(&mixer, 1.0);
        assert!((mixer.position() - 4.0).abs() < 1e-6);
    }

    #[test]
    fn a_loop_past_the_end_wraps_at_the_end_and_tiny_ones_are_ignored() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![constant_track(0.5, 3_000, 1000, 1.0)]);
        mixer.set_loop(Some((2.0, 9.0)));
        assert_eq!(mixer.loop_region(), Some((2.0, 3.0)));
        mixer.seek(2.5);
        mixer.play();
        run(&mixer, 1.0);
        assert!(mixer.is_playing(), "it loops rather than stopping at the end");
        assert!((mixer.position() - 2.5).abs() < 1e-6, "{}", mixer.position());

        mixer.set_loop(Some((1.0, 1.01)));
        assert_eq!(mixer.loop_region(), None);
        mixer.set_loop(None);
        assert_eq!(mixer.loop_region(), None);
    }

    #[test]
    fn sums_tracks_and_advances_the_playhead() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![
            constant_track(0.25, 48_000, 48_000, 1.0),
            constant_track(0.25, 48_000, 48_000, 1.0),
        ]);
        mixer.play();

        let mut ramp = 1.0; // skip the fade-in for a clean reading
        let mut data = vec![0.0f32; 480 * 2];
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);

        assert!((data[0] - 0.5).abs() < 1e-4, "two tracks should sum: {}", data[0]);
        assert!((mixer.position() - 0.01).abs() < 1e-6, "480 frames at 48k = 10ms");
    }

    #[test]
    fn effect_tails_lengthen_the_session_and_survive_a_new_mix() {
        let echo = TrackFx {
            reverb: 0.0,
            delay: 0.01,
            feedback: 0.0,
            wet: 1.0,
            dry: 1.0,
            duck: 0.0,
            duck_release: 0.5,
            bpm: 0.0,
            eq: Default::default(),
            drive: Default::default(),
            comp: Default::default(),
            lanes: Vec::new(),
        };
        // A click: 1.0 for one frame, then 9 ms of silence.
        let click = || {
            let mut samples = vec![0.0f32; 480];
            samples[0] = 1.0;
            Track::new(
                Arc::new(DecodedAudio {
                    channels: vec![samples],
                    sample_rate: 48_000,
                    codec: "test".into(),
                    bits_per_sample: None,
                }),
                1.0,
                false,
                0.0,
            )
            .with_fx(7, Some(echo.clone()))
        };
        let mixer = Mixer::default();
        mixer.set_tracks(vec![click()]);
        assert!(mixer.duration() > 0.01 + 0.009, "the echo rings past the clip");
        mixer.play();

        let mut ramp = 1.0;
        let mut first = vec![0.0f32; 240 * 2];
        mixer.fill(&mut first, 2, 48_000.0, &mut ramp);
        // Re-sending the mix, as any slider move does, must not lose the echo.
        mixer.set_tracks(vec![click()]);
        let mut second = vec![0.0f32; 480 * 2];
        mixer.fill(&mut second, 2, 48_000.0, &mut ramp);
        // The echo of the click lands 10 ms in: frame 480, i.e. 240 into `second`.
        assert!(second[240 * 2] > 0.9, "echo after a new mix: {}", second[240 * 2]);
    }

    #[test]
    fn muted_and_gain_staged_tracks_are_honoured() {
        let mixer = Mixer::default();
        let mut quiet = constant_track(1.0, 48_000, 48_000, 0.5);
        quiet.muted = false;
        let mut silent = constant_track(1.0, 48_000, 48_000, 1.0);
        silent.muted = true;
        mixer.set_tracks(vec![quiet, silent]);
        mixer.play();

        let mut ramp = 1.0;
        let mut data = vec![0.0f32; 64];
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);

        assert!((data[0] - 0.5).abs() < 1e-4, "expected only the 0.5-gain track");
    }

    #[test]
    fn paused_output_is_silent_and_the_playhead_holds() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![constant_track(1.0, 48_000, 48_000, 1.0)]);
        mixer.seek(0.5);

        let mut ramp = 0.0;
        let mut data = vec![1.0f32; 64];
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);

        assert!(data.iter().all(|s| *s == 0.0));
        assert_eq!(mixer.position(), 0.5);
    }

    #[test]
    fn playback_stops_at_the_end_of_the_longest_track() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![
            constant_track(0.5, 480, 48_000, 1.0),  // 10 ms
            constant_track(0.5, 960, 48_000, 1.0),  // 20 ms
        ]);
        assert!((mixer.duration() - 0.02).abs() < 1e-9);

        mixer.play();
        let mut ramp = 1.0;
        let mut data = vec![0.0f32; 4800 * 2]; // 100 ms, well past the end
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);

        assert!(!mixer.is_playing());
        assert!((mixer.position() - 0.02).abs() < 1e-6);
    }

    #[test]
    fn playing_a_selection_stops_at_its_end() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![constant_track(0.5, 4800, 48_000, 1.0)]); // 100 ms

        mixer.seek(0.02);
        mixer.play_until(0.05);
        let mut ramp = 1.0;
        let mut data = vec![0.0f32; 4800 * 2];
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);

        assert!(!mixer.is_playing());
        assert!((mixer.position() - 0.05).abs() < 1e-6);
        assert_eq!(data[2000 * 2], 0.0, "silent once the selection has ended");

        // The next plain play runs on to the end of the session.
        mixer.play();
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);
        assert!((mixer.position() - 0.1).abs() < 1e-6);
    }

    #[test]
    fn an_offset_track_is_silent_until_it_starts_and_extends_the_session() {
        let mixer = Mixer::default();
        let mut late = constant_track(0.5, 480, 48_000, 1.0); // 10 ms long
        late.offset_secs = 0.01;
        mixer.set_tracks(vec![late]);
        assert!((mixer.duration() - 0.02).abs() < 1e-9, "10 ms offset + 10 ms of audio");

        mixer.play();
        let mut ramp = 1.0;
        let mut data = vec![0.0f32; 960 * 2]; // 20 ms
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);

        assert_eq!(data[100 * 2], 0.0, "before the offset");
        assert!((data[700 * 2] - 0.5).abs() < 1e-4, "after the offset: {}", data[700 * 2]);
    }

    #[test]
    fn master_gain_and_limiter_shape_the_output() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![constant_track(0.8, 48_000, 48_000, 1.0)]);
        mixer.play();

        mixer.set_master(MasterBus { gain: 0.5, limiter: false });
        let mut ramp = 1.0;
        let mut data = vec![0.0f32; 64];
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);
        assert!((data[0] - 0.4).abs() < 1e-6, "half gain: {}", data[0]);

        mixer.set_master(MasterBus { gain: 2.0, limiter: true });
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);
        assert!(data.iter().all(|s| s.abs() <= super::super::master::LIMIT_THRESHOLD + 1e-6));
    }

    #[test]
    fn a_pattern_loops_while_the_transport_is_stopped() {
        let mixer = Mixer::default();
        // 4 frames: 0.1, 0.2, 0.3, 0.4 — then back to the start.
        let samples = vec![0.1f32, 0.2, 0.3, 0.4];
        mixer.set_pattern_loop(Some(Arc::new(DecodedAudio {
            channels: vec![samples.clone(), samples],
            sample_rate: 48_000,
            codec: "test".into(),
            bits_per_sample: None,
        })));

        let mut ramp = 0.0;
        let mut data = vec![0.0f32; 6 * 2];
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);
        let left: Vec<f32> = data.iter().step_by(2).copied().collect();
        let expected = [0.1, 0.2, 0.3, 0.4, 0.1, 0.2];
        for (got, want) in left.iter().zip(expected) {
            assert!((got - want).abs() < 1e-6, "{left:?}");
        }
        assert!(!mixer.is_playing(), "previewing must not start the transport");

        mixer.set_pattern_loop(None);
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);
        assert!(data.iter().all(|s| *s == 0.0));
    }

    #[test]
    fn a_preview_plays_over_a_stopped_session_and_rewinds_at_its_end() {
        let mixer = Mixer::default();
        mixer.set_tracks(vec![constant_track(1.0, 48_000, 48_000, 1.0)]);
        mixer.start_preview(Preview {
            name: "tune.wav".into(),
            audio: constant_track(0.25, 960, 48_000, 1.0).audio, // 20 ms
        });

        let mut ramp = 0.0;
        let mut preview_ramp = 1.0;
        let mut data = vec![0.0f32; 480 * 2];
        mixer.fill(&mut data, 2, 48_000.0, &mut ramp);
        mixer.fill_preview(&mut data, 2, 48_000.0, &mut preview_ramp);

        assert!((data[0] - 0.25).abs() < 1e-4, "only the preview is audible: {}", data[0]);
        assert_eq!(mixer.position(), 0.0, "the session playhead does not move");
        assert!((mixer.preview_position() - 0.01).abs() < 1e-6);

        let mut rest = vec![0.0f32; 4800 * 2];
        mixer.fill_preview(&mut rest, 2, 48_000.0, &mut preview_ramp);
        assert!(!mixer.is_preview_playing());
        assert_eq!(mixer.preview_position(), 0.0);
    }

    #[test]
    fn different_sample_rates_land_at_the_same_point_in_time() {
        // A ramp signal at two rates: reading 0.5s in should give the same value.
        let make = |rate: u32| {
            let frames = rate as usize;
            let samples: Vec<f32> = (0..frames).map(|i| i as f32 / frames as f32).collect();
            Track {
                audio: Arc::new(DecodedAudio {
                    channels: vec![samples.clone(), samples],
                    sample_rate: rate,
                    codec: "test".into(),
                    bits_per_sample: None,
                }),
                gain: 1.0,
                muted: false,
                offset_secs: 0.0,
                id: 0,
                fx: None,
                fx_state: None,
            }
        };

        for rate in [44_100u32, 48_000, 22_050] {
            let mixer = Mixer::default();
            mixer.set_tracks(vec![make(rate)]);
            mixer.seek(0.5);
            mixer.play();

            let mut ramp = 1.0;
            let mut data = vec![0.0f32; 2];
            mixer.fill(&mut data, 2, 48_000.0, &mut ramp);

            assert!(
                (data[0] - 0.5).abs() < 1e-3,
                "rate {rate} read {} at the halfway point",
                data[0]
            );
        }
    }
}
