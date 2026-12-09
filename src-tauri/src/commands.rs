//! Tauri commands: the whole surface the UI talks to.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::audio::engine::{AudioEngine, Preview, Track};
use crate::audio::encode::{self, ExportFormat};
use crate::audio::fx::TrackFx;
use crate::audio::master::MasterBus;
use crate::audio::pattern::{self, Pattern};
use crate::audio::recording::{self, Recorder, RecordingSource};
use crate::audio::analysis::{self, VocalAnalysis};
use crate::audio::{decode, edit, export, peaks, voice, ClipEntry, ClipStore, Clipboard};
use crate::audio::decode::DecodedAudio;
use crate::audio::progress::{self, Progress};
use crate::workspace::{
    self, BeatTrack, ProjectStem, ProjectSummary, ProjectTrack, RecoveryInfo, RecoveryStem,
    RecoveryTrack, SavedPattern, StemToSave, TuneInfo, Workspace,
};

/// Everything the UI needs to describe an imported file.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ClipInfo {
    pub id: u64,
    pub name: String,
    pub path: String,
    pub sample_rate: u32,
    pub channel_count: usize,
    pub frame_count: usize,
    pub duration_secs: f64,
    pub codec: String,
    pub bits_per_sample: Option<u32>,
    pub file_size_bytes: u64,
    /// Bumped on every edit; the UI refetches peaks when it changes.
    pub version: u32,
    pub can_undo: bool,
    pub can_redo: bool,
}

fn clip_info(id: u64, entry: &ClipEntry) -> ClipInfo {
    ClipInfo {
        id,
        name: entry.name.clone(),
        path: entry.path.clone(),
        sample_rate: entry.audio.sample_rate,
        channel_count: entry.audio.channel_count(),
        frame_count: entry.audio.frame_count(),
        duration_secs: entry.audio.duration_secs(),
        codec: entry.audio.codec.clone(),
        bits_per_sample: entry.audio.bits_per_sample,
        file_size_bytes: entry.file_size_bytes,
        version: entry.version,
        can_undo: entry.can_undo(),
        can_redo: entry.can_redo(),
    }
}

/// Long jobs the UI is watching, by the id it gave each, with the flag that
/// cancels it.
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<u64, Arc<AtomicBool>>>);

#[derive(Serialize, Clone)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
struct JobProgress {
    job: u64,
    fraction: f32,
}

/// Stops watching a job when it ends, however it ends.
struct JobGuard {
    app: AppHandle,
    job: Option<u64>,
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        if let Some(job) = self.job {
            self.app.state::<Jobs>().0.lock().unwrap().remove(&job);
        }
    }
}

/// Starts a job the UI asked to watch as `job`: its progress goes out as
/// `job-progress` events, and `cancel_job` stops it. Without an id, the work
/// runs unwatched. Keep the guard alive for as long as the job runs.
fn start_job(app: &AppHandle, job: Option<u64>) -> (Progress, JobGuard) {
    let guard = JobGuard { app: app.clone(), job };
    let Some(id) = job else { return (Progress::none(), guard) };
    let cancelled = Arc::new(AtomicBool::new(false));
    app.state::<Jobs>().0.lock().unwrap().insert(id, Arc::clone(&cancelled));
    let emitter = app.clone();
    let progress = Progress::new(cancelled, move |fraction| {
        let _ = emitter.emit("job-progress", JobProgress { job: id, fraction });
    });
    (progress, guard)
}

/// Stops a job at its next check. It ends with the error "cancelled", having
/// changed nothing. A job already finished is left alone.
#[tauri::command]
pub fn cancel_job(job: u64, jobs: State<Jobs>) {
    if let Some(flag) = jobs.0.lock().unwrap().get(&job) {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Runs slow work (decoding, DSP, rendering, encoding, disk I/O) on Tauri's
/// blocking thread pool.
///
/// A plain `#[tauri::command]` runs on the main thread and freezes the window
/// until it returns, and `#[tauri::command(async)]` on a sync function ties up
/// one of the async runtime's few worker threads instead. Anything that can
/// take more than a frame goes through here. State is reached through `app`,
/// since a `State` borrowed from the command can't cross onto another thread.
async fn off_main<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(&app))
        .await
        .map_err(|e| format!("background task failed: {e}"))?
}

/// Applies an edit to a clip off the main thread. See `ClipStore::edit` for
/// what happens when the clip changes while the edit runs.
async fn edit_clip(
    app: AppHandle,
    clip_id: u64,
    f: impl Fn(&DecodedAudio) -> Result<DecodedAudio, String> + Send + 'static,
) -> Result<ClipInfo, String> {
    off_main(app, move |app| {
        app.state::<ClipStore>().edit(clip_id, f, |entry| clip_info(clip_id, entry))
    })
    .await
}

/// Puts new audio in the store and describes it for the UI.
fn insert_clip(store: &ClipStore, audio: DecodedAudio, name: String, path: String, size: u64) -> Result<ClipInfo, String> {
    let id = store.insert(audio, name, path, size);
    store.with(id, |entry| clip_info(id, entry))
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PeakData {
    pub clip_id: u64,
    pub start_frame: usize,
    pub end_frame: usize,
    pub width: usize,
    /// One flat `[min, max, rms, ...]` array per channel.
    pub channels: Vec<Vec<f32>>,
}

/// One track's contribution to the mix, as the UI has it staged.
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct TrackSetting {
    pub clip_id: u64,
    pub gain: f32,
    pub muted: bool,
    /// Where the track starts on the session timeline, in seconds.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<f64>", optional))]
    pub offset_secs: f64,
    /// Reverb, delay, wet and dry.
    #[serde(default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub fx: Option<TrackFx>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct TransportState {
    pub playing: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
    /// False when no output device could be opened; `error` says why.
    pub ready: bool,
    pub error: Option<String>,
    pub output_sample_rate: u32,
}

/// Files given on the command line (`zwaveEditor a.wav b.wav`), pending pickup
/// by the UI on startup.
#[derive(Default)]
pub struct StartupFiles(pub Mutex<Vec<String>>);

impl StartupFiles {
    /// Reads argv, keeping the arguments that name files that exist.
    pub fn from_args() -> Self {
        let paths = std::env::args()
            .skip(1)
            .filter(|arg| !arg.starts_with('-') && Path::new(arg).is_file())
            .collect();
        StartupFiles(Mutex::new(paths))
    }
}

/// Returns the startup files once, then forgets them, so a reload does not
/// reopen everything.
#[tauri::command]
pub fn take_startup_files(startup: State<StartupFiles>) -> Vec<String> {
    std::mem::take(&mut *startup.0.lock().unwrap())
}

#[tauri::command]
pub async fn import_audio(app: AppHandle, path: String, job: Option<u64>) -> Result<ClipInfo, String> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        let path_buf = PathBuf::from(&path);
        let audio = decode::decode_file_with(&path_buf, &progress)?;
        let size = std::fs::metadata(&path_buf).map(|m| m.len()).unwrap_or(0);
        insert_clip(&app.state(), audio, file_name(&path_buf), path, size)
    })
    .await
}

/// Peaks scan every sample in the span, which on a long clip zoomed out is
/// tens of milliseconds, so they are computed off the main thread and without
/// the store lock held.
#[tauri::command]
pub async fn get_peaks(
    app: AppHandle,
    clip_id: u64,
    start_frame: usize,
    end_frame: usize,
    width: usize,
) -> Result<PeakData, String> {
    // Guard against a pathological width; the UI asks for roughly one bucket per pixel.
    let width = width.clamp(1, 8192);

    off_main(app, move |app| {
        let audio = app
            .state::<ClipStore>()
            .audio(clip_id)
            .ok_or_else(|| format!("clip {clip_id} is not open"))?;
        let total = audio.frame_count();
        let start = start_frame.min(total);
        let end = end_frame.clamp(start, total);

        Ok(PeakData {
            clip_id,
            start_frame: start,
            end_frame: end,
            width,
            channels: audio
                .channels
                .iter()
                .map(|samples| peaks::compute(samples, start, end, width))
                .collect(),
        })
    })
    .await
}

#[tauri::command]
pub fn close_clip(clip_id: u64, store: State<ClipStore>) {
    store.remove(clip_id);
}

/// Removes the selected span, closing the gap.
#[tauri::command]
pub async fn delete_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::delete_range(audio, start, end)
    }).await
}

/// Keeps only the selected span.
#[tauri::command]
pub async fn crop_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::crop_range(audio, start, end)
    }).await
}

/// Copies the selected span to the clipboard. Returns its length in seconds.
#[tauri::command]
pub async fn copy_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<f64, String> {
    off_main(app, move |app| {
        let audio = app
            .state::<ClipStore>()
            .audio(clip_id)
            .ok_or_else(|| format!("clip {clip_id} is not open"))?;
        let (start, end) = edit::frame_range(&audio, start_secs, end_secs);
        let copied = edit::copy_range(&audio, start, end)?;
        let duration = copied.duration_secs();
        *app.state::<Clipboard>().0.lock().unwrap() = Some(std::sync::Arc::new(copied));
        Ok(duration)
    })
    .await
}

/// Replaces the span with the clipboard; an empty span inserts at that point.
/// `silence_secs` of blank filler go in ahead of the pasted audio.
#[tauri::command]
pub async fn paste_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    silence_secs: f64,
) -> Result<ClipInfo, String> {
    let copied = app
        .state::<Clipboard>()
        .0
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "nothing has been copied yet".to_string())?;
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        let silence = (silence_secs.max(0.0) * audio.sample_rate as f64).round() as usize;
        edit::paste_after_silence(audio, start, end, silence, &copied)
    })
    .await
}

/// Rate and channel count for a blank track when nothing else suggests one.
const BLANK_SAMPLE_RATE: u32 = 48_000;
const BLANK_CHANNELS: usize = 2;

/// Opens a new clip of `seconds` of silence. It takes the clipboard's format
/// when there is one, so pasting into it needs no conversion.
#[tauri::command]
pub fn new_blank_clip(
    seconds: f64,
    name: String,
    store: State<ClipStore>,
    clipboard: State<Clipboard>,
) -> Result<ClipInfo, String> {
    if !(seconds > 0.0) {
        return Err("a blank track needs a length".to_string());
    }
    let (sample_rate, channels) = clipboard
        .0
        .lock()
        .unwrap()
        .as_ref()
        .map_or((BLANK_SAMPLE_RATE, BLANK_CHANNELS), |copied| {
            (copied.sample_rate, copied.channel_count())
        });
    let frames = (seconds * sample_rate as f64).round() as usize;
    let audio = edit::silence(frames.max(1), sample_rate, channels);
    let size = (audio.frame_count() * audio.channel_count() * 4) as u64;
    let name = if name.trim().is_empty() { "Blank".to_string() } else { name };
    let id = store.insert(audio, name.clone(), format!("blank://{name}"), size);
    store.with(id, |entry| clip_info(id, entry))
}

/// Opens what is on the clipboard as a new clip of its own.
#[tauri::command]
pub async fn new_clip_from_clipboard(app: AppHandle, name: String) -> Result<ClipInfo, String> {
    off_main(app, move |app| {
        let copied = app
            .state::<Clipboard>()
            .0
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "nothing has been copied yet".to_string())?;
        let audio = edit::copy_range(&copied, 0, copied.frame_count())?;
        let size = (audio.frame_count() * audio.channel_count() * 4) as u64;
        let name = if name.trim().is_empty() { "Copied".to_string() } else { name };
        insert_clip(&app.state(), audio, name.clone(), format!("clipboard://{name}"), size)
    })
    .await
}

#[tauri::command]
pub fn undo_edit(clip_id: u64, store: State<ClipStore>) -> Result<ClipInfo, String> {
    store.undo(clip_id, |entry| clip_info(clip_id, entry))
}

#[tauri::command]
pub fn redo_edit(clip_id: u64, store: State<ClipStore>) -> Result<ClipInfo, String> {
    store.redo(clip_id, |entry| clip_info(clip_id, entry))
}

/// Gives a clip a new name, as typed on its track header.
#[tauri::command]
pub fn rename_clip(clip_id: u64, name: String, store: State<ClipStore>) -> Result<ClipInfo, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("give the track a name".to_string());
    }
    store.rename(clip_id, name.to_string(), |entry| clip_info(clip_id, entry))
}

/// Writes each clip to its own file in `format` inside `directory`, at its native rate
/// and channel count. Returns the paths written.
#[tauri::command]
pub async fn export_tracks(
    app: AppHandle,
    clip_ids: Vec<u64>,
    directory: String,
    format: ExportFormat,
    job: Option<u64>,
) -> Result<Vec<String>, String> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        export_tracks_blocking(&app.state(), clip_ids, directory, format, &progress)
    })
    .await
}

fn export_tracks_blocking(
    store: &ClipStore,
    clip_ids: Vec<u64>,
    directory: String,
    format: ExportFormat,
    progress: &Progress,
) -> Result<Vec<String>, String> {
    if clip_ids.is_empty() {
        return Err("no tracks are selected for the master".to_string());
    }

    let mut written = Vec::new();
    let count = clip_ids.len();
    for (index, clip_id) in clip_ids.into_iter().enumerate() {
        let (audio, name) = store.with(clip_id, |entry| {
            (std::sync::Arc::clone(&entry.audio), entry.name.clone())
        })?;

        let stem = Path::new(&name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("track");
        let path = unique_path(Path::new(&directory).join(format!("{stem}.{}", format.extension())));

        encode::write_audio_with(&path, &audio.channels, audio.sample_rate, format, &progress.share(index, count))?;
        written.push(path.to_string_lossy().to_string());
    }

    Ok(written)
}

/// Mixes the selected tracks down to a single stereo file in `format`.
#[tauri::command]
pub async fn export_master(
    app: AppHandle,
    tracks: Vec<TrackSetting>,
    path: String,
    format: ExportFormat,
    master: Option<MasterBus>,
    job: Option<u64>,
) -> Result<String, String> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        export_master_blocking(&app.state(), tracks, path, format, master, &progress)
    })
    .await
}

fn export_master_blocking(
    store: &ClipStore,
    tracks: Vec<TrackSetting>,
    path: String,
    format: ExportFormat,
    master: Option<MasterBus>,
    progress: &Progress,
) -> Result<String, String> {
    let mut sources = Vec::new();
    let mut sample_rate = 0;

    for setting in tracks {
        if setting.muted {
            continue;
        }
        let audio = store
            .audio(setting.clip_id)
            .ok_or_else(|| format!("clip {} is not open", setting.clip_id))?;
        // Render at the highest rate present, so nothing is downsampled.
        sample_rate = sample_rate.max(audio.sample_rate);
        sources.push((audio, setting.gain, start_offset(setting.offset_secs), setting.fx));
    }

    if sources.is_empty() {
        return Err("no tracks are selected for the master".to_string());
    }

    // Mixing and encoding take roughly as long as each other.
    let rendered =
        export::render_master_fx_with(&sources, sample_rate, master.unwrap_or_default(), &progress.part(0.0, 0.5))?;
    let path_buf = PathBuf::from(&path);
    encode::write_audio_with(&path_buf, &rendered, sample_rate, format, &progress.part(0.5, 1.0))?;
    Ok(path)
}

/// Mixes tracks down into a new clip: the audio of a stem. Each track plays
/// through its volume and effects, from its offset; a muted track adds
/// nothing but still counts towards the length, so muting a track inside a
/// stem never moves where the stem ends. Long mixes take a while, so this
/// stays off the UI thread.
#[tauri::command]
pub async fn render_mix(
    app: AppHandle,
    tracks: Vec<TrackSetting>,
    name: String,
    job: Option<u64>,
) -> Result<ClipInfo, String> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        render_mix_blocking(&app.state(), tracks, name, &progress)
    })
    .await
}

fn render_mix_blocking(
    store: &ClipStore,
    tracks: Vec<TrackSetting>,
    name: String,
    progress: &Progress,
) -> Result<ClipInfo, String> {
    if tracks.is_empty() {
        return Err("a stem needs at least one track".to_string());
    }
    let mut sources = Vec::with_capacity(tracks.len());
    let mut sample_rate = 0;
    for setting in tracks {
        let audio = store
            .audio(setting.clip_id)
            .ok_or_else(|| format!("clip {} is not open", setting.clip_id))?;
        // Mix at the highest rate present, so nothing is downsampled.
        sample_rate = sample_rate.max(audio.sample_rate);
        let gain = if setting.muted { 0.0 } else { setting.gain.clamp(0.0, 4.0) };
        sources.push((audio, gain, start_offset(setting.offset_secs), setting.fx));
    }

    let audio = decode::DecodedAudio {
        channels: export::mix_fx_with(&sources, sample_rate, progress)?.into(),
        sample_rate,
        codec: "stem".into(),
        bits_per_sample: None,
    };
    let size = (audio.frame_count() * audio.channel_count() * 4) as u64;
    let name = if name.trim().is_empty() { "Stem".to_string() } else { name };
    let id = store.insert(audio, name.clone(), format!("stem://{name}"), size);
    store.with(id, |entry| clip_info(id, entry))
}

/// Replaces the whole mix. The UI sends the full track list whenever anything
/// changes, which keeps the two sides from drifting out of step.
#[tauri::command]
pub fn set_mix(
    tracks: Vec<TrackSetting>,
    store: State<ClipStore>,
    engine: State<AudioEngine>,
) -> Result<(), String> {
    let mut resolved = Vec::with_capacity(tracks.len());
    for setting in tracks {
        let audio = store
            .audio(setting.clip_id)
            .ok_or_else(|| format!("clip {} is not open", setting.clip_id))?;
        resolved.push(
            Track::new(
                audio,
                setting.gain.clamp(0.0, 4.0),
                setting.muted,
                start_offset(setting.offset_secs),
            )
            .with_fx(setting.clip_id, setting.fx),
        );
    }
    engine.mixer.set_tracks(resolved);
    Ok(())
}

/// Plays from the playhead; with `until`, stops there, as when playing a selection.
#[tauri::command]
pub fn transport_play(until: Option<f64>, engine: State<AudioEngine>) {
    // The session and a tune preview would only talk over each other.
    engine.mixer.pause_preview();
    match until {
        Some(until) => engine.mixer.play_until(until),
        None => engine.mixer.play(),
    }
}

#[tauri::command]
pub fn transport_pause(engine: State<AudioEngine>) {
    engine.mixer.pause();
}

#[tauri::command]
pub fn transport_seek(seconds: f64, engine: State<AudioEngine>) {
    engine.mixer.seek(seconds);
}

#[tauri::command]
pub fn transport_state(engine: State<AudioEngine>) -> TransportState {
    let status = engine.status();
    TransportState {
        playing: engine.mixer.is_playing(),
        position_secs: engine.mixer.position(),
        duration_secs: engine.mixer.duration(),
        ready: status.ready,
        error: status.error,
        output_sample_rate: status.sample_rate,
    }
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct InputDeviceInfo {
    pub sample_rate: u32,
    pub channels: usize,
}

#[tauri::command]
pub fn probe_input_device(source: Option<RecordingSource>) -> Result<InputDeviceInfo, String> {
    let format = Recorder::probe(source.unwrap_or_default())?;
    Ok(InputDeviceInfo {
        sample_rate: format.sample_rate,
        channels: format.channel_count,
    })
}

#[tauri::command]
pub fn start_recording(
    recorder: State<Mutex<Recorder>>,
    source: Option<RecordingSource>,
) -> Result<(), String> {
    recorder.lock().unwrap().start(source.unwrap_or_default())
}

#[tauri::command]
pub fn stop_recording(
    recorder: State<Mutex<Recorder>>,
    store: State<ClipStore>,
) -> Result<ClipInfo, String> {
    let audio = recorder.lock().unwrap().stop()?;
    let name = format!("Recording-{}", std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs());
    let size = audio.channels.iter().map(|ch| ch.len()).sum::<usize>() as u64 * 4; // f32 = 4 bytes
    let id = store.insert(audio, name.clone(), format!("recording://{}", name), size);
    store.with(id, |entry| clip_info(id, entry))
}

/// A take saved as a file, ready for a pattern row to play.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct RecordedSample {
    pub path: String,
    pub name: String,
}

/// Ends a take and keeps it in the workspace as a sound for pattern rows, with
/// the silence around it trimmed.
#[tauri::command]
pub async fn stop_recording_as_sample(app: AppHandle) -> Result<RecordedSample, String> {
    let audio = app.state::<Mutex<Recorder>>().lock().unwrap().stop()?;
    off_main(app, move |app| {
        let audio = recording::trim_silence(audio)?;
        let path = workspace::save_sample(&app.state::<Workspace>().samples_dir(), &audio)?;
        Ok(RecordedSample {
            name: path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            path: path.to_string_lossy().to_string(),
        })
    })
    .await
}

/// Ends a take and throws it away.
#[tauri::command]
pub fn cancel_recording(recorder: State<Mutex<Recorder>>) {
    recorder.lock().unwrap().cancel();
}

#[tauri::command]
pub async fn reverse_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::reverse_range(audio, start, end)
    }).await
}

#[tauri::command]
pub async fn invert_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::invert_range(audio, start, end)
    }).await
}

#[tauri::command]
pub async fn repeat_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    count: u32,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::repeat_range(audio, start, end, count)
    }).await
}

#[tauri::command]
pub async fn fill_range(
    app: AppHandle,
    clip_id: u64,
    fill_start_secs: f64,
    fill_end_secs: f64,
    source_start_secs: f64,
    source_end_secs: f64,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (fill_start, fill_end) = edit::frame_range(audio, fill_start_secs, fill_end_secs);
        let (source_start, source_end) =
            edit::frame_range(audio, source_start_secs, source_end_secs);
        edit::fill_range(audio, fill_start, fill_end, source_start, source_end)
    }).await
}

#[tauri::command]
pub async fn adjust_volume(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    gain: f32,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::adjust_volume(audio, start, end, gain)
    }).await
}

#[tauri::command]
pub async fn fade_in(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::fade_in(audio, start, end)
    }).await
}

#[tauri::command]
pub async fn fade_out(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::fade_out(audio, start, end)
    }).await
}

#[tauri::command]
pub async fn adjust_pitch(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    factor: f32,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::adjust_pitch(audio, start, end, factor)
    }).await
}

#[tauri::command]
pub async fn enhance_voice(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    chain: voice::VoiceChain,
    job: Option<u64>,
) -> Result<ClipInfo, String> {
    let (progress, guard) = start_job(&app, job);
    let result = edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        voice::enhance_with(audio, start, end, &chain, &progress)
    })
    .await;
    drop(guard);
    result
}

#[tauri::command]
pub async fn adjust_time(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    factor: f32,
) -> Result<ClipInfo, String> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::adjust_time(audio, start, end, factor)
    }).await
}

/// Joins a whole audio file onto a clip: after its end, or before its start.
#[tauri::command]
pub async fn insert_audio_file(
    app: AppHandle,
    clip_id: u64,
    path: String,
    at_end: bool,
    job: Option<u64>,
) -> Result<ClipInfo, String> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        let insert = decode::decode_file_with(Path::new(&path), &progress)?;
        app.state::<ClipStore>().edit(
            clip_id,
            |audio| {
                let at = if at_end { audio.frame_count() } else { 0 };
                edit::paste_range(audio, at, at, &insert)
            },
            |entry| clip_info(clip_id, entry),
        )
    })
    .await
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    pub path: String,
    pub is_default: bool,
    pub default_path: String,
}

fn workspace_info(workspace: &Workspace) -> WorkspaceInfo {
    WorkspaceInfo {
        path: workspace.root().to_string_lossy().to_string(),
        is_default: workspace.is_default(),
        default_path: workspace.default_root().to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub fn get_workspace(workspace: State<Workspace>) -> WorkspaceInfo {
    workspace_info(&workspace)
}

/// Points the workspace at a folder, or back at the default with no path.
#[tauri::command]
pub fn set_workspace(
    path: Option<String>,
    workspace: State<Workspace>,
    engine: State<AudioEngine>,
) -> Result<WorkspaceInfo, String> {
    workspace.set_root(path.map(PathBuf::from))?;
    // The loaded preview belongs to the tunes folder that was just left.
    engine.mixer.clear_preview();
    Ok(workspace_info(&workspace))
}

#[tauri::command]
pub fn list_tunes(workspace: State<Workspace>) -> Vec<TuneInfo> {
    workspace::list_tunes(&workspace.tunes_dir())
}

/// Copies files into the workspace's tunes folder. Returns the library as it
/// now stands, so the files that did make it show up even when one did not.
#[tauri::command]
pub async fn add_tunes(app: AppHandle, paths: Vec<String>) -> Result<AddedTunes, String> {
    off_main(app, move |app| {
        let tunes_dir = app.state::<Workspace>().tunes_dir();
        let failures = paths
            .iter()
            .filter_map(|path| workspace::add_tune(&tunes_dir, Path::new(path)).err())
            .collect();
        Ok(AddedTunes {
            tunes: workspace::list_tunes(&tunes_dir),
            failures,
        })
    })
    .await
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AddedTunes {
    pub tunes: Vec<TuneInfo>,
    pub failures: Vec<String>,
}

/// Deletes a tune's file from the tunes folder.
#[tauri::command]
pub fn remove_tune(
    name: String,
    workspace: State<Workspace>,
    engine: State<AudioEngine>,
) -> Result<Vec<TuneInfo>, String> {
    let tunes_dir = workspace.tunes_dir();
    if engine.mixer.preview_name().as_deref() == Some(name.as_str()) {
        engine.mixer.clear_preview();
    }
    workspace::remove_tune(&tunes_dir, &name)?;
    Ok(workspace::list_tunes(&tunes_dir))
}

/// Plays a tune from the tunes folder: resuming it if it is the one already
/// loaded, otherwise starting it from the top.
#[tauri::command]
pub async fn preview_play(app: AppHandle, name: String) -> Result<(), String> {
    off_main(app, move |app| preview_play_blocking(name, &app.state(), &app.state())).await
}

fn preview_play_blocking(name: String, workspace: &Workspace, engine: &AudioEngine) -> Result<(), String> {
    engine.mixer.pause();
    if engine.mixer.preview_name().as_deref() == Some(name.as_str())
        && engine.mixer.resume_preview()
    {
        return Ok(());
    }

    engine.mixer.pause_preview();
    let path = workspace::tune_path(&workspace.tunes_dir(), &name)?;
    let audio = decode::decode_file(&path)?;
    engine.mixer.start_preview(Preview {
        name,
        audio: std::sync::Arc::new(audio),
    });
    Ok(())
}

/// The preview key for a project's track. A `/` can't be in a file name, so
/// this never matches a tune's name.
fn project_preview_key(project: &str, index: usize) -> String {
    format!("project/{project}/{index}")
}

/// Plays one track of a saved project in the preview player, as `preview_play`
/// does a tune. Its preview name is `project_preview_key`.
#[tauri::command]
pub async fn preview_project_track(app: AppHandle, name: String, index: usize) -> Result<(), String> {
    off_main(app, move |app| preview_project_track_blocking(name, index, &app.state(), &app.state())).await
}

fn preview_project_track_blocking(
    name: String,
    index: usize,
    workspace: &Workspace,
    engine: &AudioEngine,
) -> Result<(), String> {
    let key = project_preview_key(&name, index);
    engine.mixer.pause();
    if engine.mixer.preview_name().as_deref() == Some(key.as_str()) && engine.mixer.resume_preview()
    {
        return Ok(());
    }

    engine.mixer.pause_preview();
    let (project, dir) = workspace::read_project(&workspace.projects_dir(), &name)?;
    let track = project
        .tracks
        .into_iter()
        .nth(index)
        .ok_or_else(|| format!("{name} has no track {}", index + 1))?;
    let (_, audio, _, _) = decode_project_track(&dir, track, &Progress::none())?;
    engine.mixer.start_preview(Preview {
        name: key,
        audio: std::sync::Arc::new(audio),
    });
    Ok(())
}

#[tauri::command]
pub fn preview_pause(engine: State<AudioEngine>) {
    engine.mixer.pause_preview();
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PreviewState {
    /// The tune that is loaded, playing or paused.
    pub name: Option<String>,
    pub playing: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
}

#[tauri::command]
pub fn preview_state(engine: State<AudioEngine>) -> PreviewState {
    PreviewState {
        name: engine.mixer.preview_name(),
        playing: engine.mixer.is_preview_playing(),
        position_secs: engine.mixer.preview_position(),
        duration_secs: engine.mixer.preview_duration(),
    }
}

/// One track of a project being saved: which clip, and how it is staged.
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ProjectTrackSetting {
    pub clip_id: u64,
    pub gain: f32,
    pub muted: bool,
    pub soloed: bool,
    pub in_master: bool,
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<f64>", optional))]
    pub offset_secs: f64,
    #[serde(default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub pattern_id: Option<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub fx: Option<TrackFx>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub stem_id: Option<String>,
}

/// A stem in a project being saved: the tracks its track was mixed from.
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct StemSetting {
    pub id: String,
    pub name: String,
    pub tracks: Vec<ProjectTrackSetting>,
}

/// One track of a project that was opened, shaped like the UI's own `Track`.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct OpenedTrack {
    pub clip: ClipInfo,
    pub gain: f32,
    pub muted: bool,
    pub soloed: bool,
    pub in_master: bool,
    pub offset: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub pattern_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub fx: Option<TrackFx>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub stem_id: Option<String>,
}

/// A stem of a project that was opened, its tracks loaded as clips.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct OpenedStem {
    pub id: String,
    pub name: String,
    pub tracks: Vec<OpenedTrack>,
}

/// A project that was opened: its tracks, every pattern kept in it, and its stems.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct OpenedProject {
    pub tracks: Vec<OpenedTrack>,
    pub patterns: Vec<SavedPattern>,
    pub stems: Vec<OpenedStem>,
}

/// Saves the session into the workspace as a project. Returns its folder.
#[tauri::command]
pub async fn save_project(
    app: AppHandle,
    name: String,
    tracks: Vec<ProjectTrackSetting>,
    patterns: Vec<SavedPattern>,
    stems: Option<Vec<StemSetting>>,
    job: Option<u64>,
) -> Result<String, String> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        save_project_blocking(name, tracks, patterns, stems, &app.state(), &app.state(), &progress)
    })
    .await
}

fn save_project_blocking(
    name: String,
    tracks: Vec<ProjectTrackSetting>,
    patterns: Vec<SavedPattern>,
    stems: Option<Vec<StemSetting>>,
    workspace: &Workspace,
    store: &ClipStore,
    progress: &Progress,
) -> Result<String, String> {
    let resolved = resolve_project_tracks(store, tracks)?;
    let stems = stems
        .unwrap_or_default()
        .into_iter()
        .map(|stem| {
            Ok(StemToSave {
                id: stem.id,
                name: stem.name,
                tracks: resolve_project_tracks(store, stem.tracks)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let dir = workspace::save_project_with_stems(
        &workspace.projects_dir(),
        &name,
        resolved,
        patterns,
        stems,
        progress,
    )?;
    Ok(dir.to_string_lossy().to_string())
}

/// Pairs each staged track with its clip's audio and name, ready to write.
fn resolve_project_tracks(
    store: &ClipStore,
    tracks: Vec<ProjectTrackSetting>,
) -> Result<Vec<(ProjectTrack, std::sync::Arc<decode::DecodedAudio>)>, String> {
    let mut resolved = Vec::with_capacity(tracks.len());
    for setting in tracks {
        let (audio, track_name) = store.with(setting.clip_id, |entry| {
            (std::sync::Arc::clone(&entry.audio), entry.name.clone())
        })?;
        resolved.push((project_track(setting, track_name), audio));
    }
    Ok(resolved)
}

/// A staged track as a project records it; `file` is filled in when written.
fn project_track(setting: ProjectTrackSetting, name: String) -> ProjectTrack {
    ProjectTrack {
        name,
        file: String::new(),
        gain: setting.gain,
        muted: setting.muted,
        soloed: setting.soloed,
        in_master: setting.in_master,
        offset_secs: start_offset(setting.offset_secs),
        pattern_id: setting.pattern_id,
        fx: setting.fx,
        stem_id: setting.stem_id,
    }
}

/// Autosaves and clears of the recovery copy go one at a time.
static RECOVERY_LOCK: Mutex<()> = Mutex::new(());

/// Identifies this run of the app. Clip ids restart at 1 on every launch, so
/// recovery audio is keyed by run as well, or a new clip 3 could be mistaken
/// for an old clip 3 already on disk.
fn run_id() -> u64 {
    static RUN: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    *RUN.get_or_init(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64
    })
}

/// Pairs each staged track with its clip's audio, keyed by run, clip and
/// version so unchanged audio is not written again.
fn resolve_recovery_tracks(
    store: &ClipStore,
    tracks: Vec<ProjectTrackSetting>,
) -> Result<Vec<RecoveryTrack>, String> {
    tracks
        .into_iter()
        .map(|setting| {
            let clip_id = setting.clip_id;
            let (audio, name, version) = store.with(clip_id, |entry| {
                (std::sync::Arc::clone(&entry.audio), entry.name.clone(), entry.version)
            })?;
            Ok(RecoveryTrack {
                track: project_track(setting, name),
                audio,
                key: format!("{}-{clip_id}-{version}", run_id()),
            })
        })
        .collect()
}

/// Writes the session to the workspace's recovery folder, for restoring after
/// a crash. `project_name` is the project it belongs to, if it has been saved
/// or opened as one.
#[tauri::command]
pub async fn autosave_session(
    app: AppHandle,
    project_name: Option<String>,
    tracks: Vec<ProjectTrackSetting>,
    patterns: Vec<SavedPattern>,
    stems: Option<Vec<StemSetting>>,
) -> Result<(), String> {
    off_main(app, move |app| {
        let store = app.state::<ClipStore>();
        let tracks = resolve_recovery_tracks(&store, tracks)?;
        let stems = stems
            .unwrap_or_default()
            .into_iter()
            .map(|stem| {
                Ok(RecoveryStem {
                    id: stem.id,
                    name: stem.name,
                    tracks: resolve_recovery_tracks(&store, stem.tracks)?,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let _one_at_a_time = RECOVERY_LOCK.lock().unwrap();
        workspace::write_recovery(
            &app.state::<Workspace>().recovery_dir(),
            project_name,
            tracks,
            patterns,
            stems,
        )
    })
    .await
}

/// The autosave left by an earlier run, if there is one.
#[tauri::command]
pub fn recovery_info(workspace: State<Workspace>) -> Option<RecoveryInfo> {
    workspace::recovery_info(&workspace.recovery_dir())
}

/// Opens the autosave as `open_project` opens a project. The autosave stays on
/// disk until the next one replaces it, so a crash straight after loses nothing.
#[tauri::command]
pub async fn open_recovery(app: AppHandle) -> Result<OpenedProject, String> {
    off_main(app, move |app| {
        let read = workspace::read_recovery(&app.state::<Workspace>().recovery_dir());
        open_project_from(read, &app.state(), &Progress::none())
    })
    .await
}

/// Throws the autosave away: the work was saved, or the user chose to discard it.
#[tauri::command]
pub async fn clear_recovery(app: AppHandle) -> Result<(), String> {
    off_main(app, move |app| {
        let _one_at_a_time = RECOVERY_LOCK.lock().unwrap();
        workspace::clear_recovery(&app.state::<Workspace>().recovery_dir())
    })
    .await
}

#[tauri::command]
pub fn list_projects(workspace: State<Workspace>) -> Vec<ProjectSummary> {
    workspace::list_projects(&workspace.projects_dir())
}

/// Loads a project's tracks as new clips. Nothing is opened if any track fails.
#[tauri::command]
pub async fn open_project(app: AppHandle, name: String, job: Option<u64>) -> Result<OpenedProject, String> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        let workspace = app.state::<Workspace>();
        open_project_from(workspace::read_project(&workspace.projects_dir(), &name), &app.state(), &progress)
    })
    .await
}

/// Loads a project that was read from disk, with the folder its audio is in.
fn open_project_from(
    read: Result<(workspace::ProjectFile, PathBuf), String>,
    store: &ClipStore,
    progress: &Progress,
) -> Result<OpenedProject, String> {
    let (project, dir) = read?;
    let patterns = project.patterns;

    // Decode everything before opening anything, so a bad file opens nothing.
    // Each track, stems' included, is an equal share of the bar.
    let count = project.tracks.len() + project.stems.iter().map(|s| s.tracks.len()).sum::<usize>();
    let decoded_so_far = std::cell::Cell::new(0);
    let decode_all = |tracks: Vec<ProjectTrack>| {
        tracks
            .into_iter()
            .map(|track| {
                let share = progress.share(decoded_so_far.get(), count);
                decoded_so_far.set(decoded_so_far.get() + 1);
                decode_project_track(&dir, track, &share)
            })
            .collect::<Result<Vec<_>, String>>()
    };
    let decoded = decode_all(project.tracks)?;
    let decoded_stems = project
        .stems
        .into_iter()
        .map(|ProjectStem { id, name, tracks }| Ok((id, name, decode_all(tracks)?)))
        .collect::<Result<Vec<_>, String>>()?;

    let insert_all = |decoded: Vec<LoadedTrack>| {
        decoded
            .into_iter()
            .map(|loaded| insert_project_track(store, loaded))
            .collect::<Result<Vec<_>, String>>()
    };
    let tracks = insert_all(decoded)?;
    let stems = decoded_stems
        .into_iter()
        .map(|(id, name, decoded)| Ok(OpenedStem { id, name, tracks: insert_all(decoded)? }))
        .collect::<Result<Vec<_>, String>>()?;

    Ok(OpenedProject { tracks, patterns, stems })
}

/// One track of a saved project, as listed before any audio is loaded.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ProjectTrackSummary {
    pub index: usize,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub pattern_id: Option<String>,
}

/// What a saved project holds, for picking parts of it to bring into this session.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ProjectContents {
    pub tracks: Vec<ProjectTrackSummary>,
    pub patterns: Vec<SavedPattern>,
}

/// Lists a project's tracks and patterns without loading any audio.
#[tauri::command]
pub fn project_contents(name: String, workspace: State<Workspace>) -> Result<ProjectContents, String> {
    let (project, _) = workspace::read_project(&workspace.projects_dir(), &name)?;
    let tracks = project
        .tracks
        .into_iter()
        .enumerate()
        .map(|(index, track)| ProjectTrackSummary {
            index,
            name: track.name,
            pattern_id: track.pattern_id,
        })
        .collect();
    Ok(ProjectContents { tracks, patterns: project.patterns })
}

/// Loads one track of a saved project as a new clip, staged as it was saved.
#[tauri::command]
pub async fn import_project_track(app: AppHandle, name: String, index: usize) -> Result<OpenedTrack, String> {
    off_main(app, move |app| {
        let (project, dir) = workspace::read_project(&app.state::<Workspace>().projects_dir(), &name)?;
        let track = project
            .tracks
            .into_iter()
            .nth(index)
            .ok_or_else(|| format!("{name} has no track {}", index + 1))?;
        // One track comes as audio; the stem it was mixed from stays behind.
        let mut opened = insert_project_track(&app.state(), decode_project_track(&dir, track, &Progress::none())?)?;
        opened.stem_id = None;
        Ok(opened)
    })
    .await
}

type LoadedTrack = (ProjectTrack, decode::DecodedAudio, PathBuf, u64);

fn decode_project_track(dir: &Path, track: ProjectTrack, progress: &Progress) -> Result<LoadedTrack, String> {
    let path = dir.join(&track.file);
    let audio = decode::decode_file_with(&path, progress)
        .map_err(|e| if progress::is_cancelled(&e) { e } else { format!("{}: {e}", track.name) })?;
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok((track, audio, path, size))
}

fn insert_project_track(store: &ClipStore, loaded: LoadedTrack) -> Result<OpenedTrack, String> {
    let (track, audio, path, size) = loaded;
    let id = store.insert(audio, track.name, path.to_string_lossy().to_string(), size);
    Ok(OpenedTrack {
        clip: store.with(id, |entry| clip_info(id, entry))?,
        gain: track.gain,
        muted: track.muted,
        soloed: track.soloed,
        in_master: track.in_master,
        offset: start_offset(track.offset_secs),
        pattern_id: track.pattern_id,
        fx: track.fx,
        stem_id: track.stem_id,
    })
}

/// Writes the session's beats to a JSON file: every pattern, and the tracks
/// made from them. No audio is written.
#[tauri::command]
pub fn export_beats(
    path: String,
    name: String,
    tracks: Vec<BeatTrack>,
    patterns: Vec<SavedPattern>,
) -> Result<(), String> {
    workspace::export_beats(Path::new(&path), &name, tracks, patterns)
}

/// Reads a beats file without rendering anything, so beats can be picked from it.
#[tauri::command]
pub fn read_beats(path: String) -> Result<workspace::BeatsFile, String> {
    workspace::import_beats(Path::new(&path))
}

/// A beats file that was imported, ready to replace the session.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ImportedBeats {
    pub name: String,
    pub tracks: Vec<OpenedTrack>,
    pub patterns: Vec<SavedPattern>,
    /// Tracks that could not be rendered (a sample row whose file is not on
    /// this machine, say), each with the reason. Their patterns still come in.
    pub skipped: Vec<String>,
}

/// Reads a beats file and renders each of its tracks from its pattern.
#[tauri::command]
pub async fn import_beats(app: AppHandle, path: String) -> Result<ImportedBeats, String> {
    off_main(app, move |app| import_beats_blocking(path, &app.state())).await
}

fn import_beats_blocking(path: String, store: &ClipStore) -> Result<ImportedBeats, String> {
    let file = workspace::import_beats(Path::new(&path))?;

    let mut tracks = Vec::with_capacity(file.tracks.len());
    let mut skipped = Vec::new();
    for track in file.tracks {
        let saved = file
            .patterns
            .iter()
            .find(|p| p.id == track.pattern_id)
            .expect("checked when the file was read");
        let rendered = serde_json::from_value::<Pattern>(saved.pattern.clone())
            .map_err(|e| e.to_string())
            .and_then(|p| pattern::render(&p));
        let audio = match rendered {
            Ok(audio) => audio,
            Err(e) => {
                skipped.push(format!("{}: {e}", track.name));
                continue;
            }
        };
        let size = (audio.frame_count() * audio.channel_count() * 4) as u64;
        let path = format!("pattern://{}", track.name);
        let id = store.insert(audio, track.name, path, size);
        tracks.push(OpenedTrack {
            clip: store.with(id, |entry| clip_info(id, entry))?,
            gain: track.gain,
            muted: track.muted,
            soloed: track.soloed,
            in_master: track.in_master,
            offset: start_offset(track.offset_secs),
            pattern_id: Some(track.pattern_id),
            fx: track.fx,
            stem_id: None,
        });
    }

    Ok(ImportedBeats { name: file.name, tracks, patterns: file.patterns, skipped })
}

/// Sets the master bus: gain on the summed mix, and whether to limit it.
#[tauri::command]
pub fn set_master(master: MasterBus, engine: State<AudioEngine>) {
    engine.mixer.set_master(master);
}

/// Renders a step pattern into a new clip, ready to be added as a track. Long
/// patterns take seconds, so this stays off the UI thread.
#[tauri::command]
pub async fn render_pattern(
    app: AppHandle,
    pattern: Pattern,
    name: String,
    job: Option<u64>,
) -> Result<ClipInfo, String> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        let audio = pattern::render_with(&pattern, &progress)?;
        let size = (audio.frame_count() * audio.channel_count() * 4) as u64;
        let name = if name.trim().is_empty() { "Pattern".to_string() } else { name };
        insert_clip(&app.state(), audio, name.clone(), format!("pattern://{name}"), size)
    })
    .await
}

/// Loops a pattern on its own, outside the timeline, so it can be heard while
/// it is edited. Calling it again swaps the loop without restarting it.
/// Starting the loop pauses the session, so the two don't play over each other.
#[tauri::command]
pub async fn preview_pattern(app: AppHandle, pattern: Pattern) -> Result<(), String> {
    off_main(app, move |app| {
        let audio = pattern::render(&pattern.truncated(pattern::PREVIEW_BARS))?;
        start_pattern_loop(&app.state(), audio);
        Ok(())
    })
    .await
}

/// Loops `audio` as the pattern preview, pausing the session first unless a
/// loop is already going (then it is swapped without restarting).
fn start_pattern_loop(engine: &AudioEngine, audio: DecodedAudio) {
    if !engine.mixer.is_pattern_looping() {
        engine.mixer.pause();
    }
    engine.mixer.set_pattern_loop(Some(std::sync::Arc::new(audio)));
}

#[tauri::command]
pub fn stop_pattern_preview(engine: State<AudioEngine>) {
    engine.mixer.set_pattern_loop(None);
}

/// Reads a vocal track for the beat generator: tempo, bar grid, accents, key,
/// chords and phrasing. A long take takes a moment, so this stays off the UI thread.
#[tauri::command]
pub async fn analyze_vocal(app: AppHandle, clip_id: u64) -> Result<VocalAnalysis, String> {
    off_main(app, move |app| {
        let audio = app.state::<ClipStore>().with(clip_id, |entry| entry.audio.clone())?;
        analysis::analyze(&audio)
    })
    .await
}

/// Where in a vocal a beat preview starts, and how loud the voice is under it.
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct VocalPreview {
    pub clip_id: u64,
    pub start_secs: f64,
    #[serde(default = "unity_gain")]
    pub gain: f32,
}

fn unity_gain() -> f32 {
    1.0
}

/// Loops a generated beat like `preview_pattern`, optionally with a stretch of
/// the vocal mixed under it so the two can be heard together.
#[tauri::command]
pub async fn preview_beat_with_vocal(
    app: AppHandle,
    pattern: Pattern,
    vocal: Option<VocalPreview>,
) -> Result<(), String> {
    off_main(app, move |app| {
        let mut audio = pattern::render(&pattern.truncated(pattern::PREVIEW_BARS))?;
        if let Some(vocal) = vocal {
            let source = app.state::<ClipStore>().with(vocal.clip_id, |entry| entry.audio.clone())?;
            // A start before zero is a pickup: the beat's first bar begins before the voice.
            let start = if vocal.start_secs.is_finite() { vocal.start_secs } else { 0.0 };
            analysis::mix_vocal(&mut audio, &source, start, vocal.gain.clamp(0.0, 2.0));
        }
        start_pattern_loop(&app.state(), audio);
        Ok(())
    })
    .await
}

/// A track cannot start before the session does.
fn start_offset(seconds: f64) -> f64 {
    if seconds.is_finite() {
        seconds.max(0.0)
    } else {
        0.0
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("untitled")
        .to_string()
}

/// Never silently overwrite: `mix.wav` becomes `mix-2.wav` if it is taken.
fn unique_path(candidate: PathBuf) -> PathBuf {
    if !candidate.exists() {
        return candidate;
    }
    let stem = candidate
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("track")
        .to_string();
    let parent = candidate.parent().map(Path::to_path_buf).unwrap_or_default();

    for suffix in 2..1000 {
        let next = parent.join(format!("{stem}-{suffix}.wav"));
        if !next.exists() {
            return next;
        }
    }
    candidate
}
