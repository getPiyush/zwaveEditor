//! Tauri commands: the whole surface the UI talks to, one module per area.
//! What they share (clip descriptions, long-job tracking, running work off
//! the main thread) lives here.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::audio::engine::{AudioEngine, Preview, Track};
use crate::audio::encode::{self, ExportFormat};
use crate::audio::fx::TrackFx;
use crate::audio::loudness::{self, LoudnessReading, LoudnessReport};
use crate::audio::master::MasterBus;
use crate::audio::pattern::{self, Pattern};
use crate::audio::recording::{self, Recorder, RecordingSource};
use crate::audio::analysis::{self, VocalAnalysis};
use crate::audio::{decode, edit, export, peaks, voice, ClipEntry, ClipStore, Clipboard};
use crate::audio::decode::DecodedAudio;
use crate::audio::progress::{self, Progress};
use crate::error::CommandError;
use crate::workspace::{
    self, BeatTrack, ProjectStem, ProjectSummary, ProjectTrack, RecoveryInfo, RecoveryStem,
    RecoveryTrack, SavedPattern, StemToSave, TuneInfo, Workspace,
};

pub mod clips;
pub mod editing;
pub mod transport;
pub mod exports;
pub mod recordings;
pub mod project;
pub mod beat;

pub use clips::StartupFiles;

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
) -> Result<T, CommandError> {
    // The work below fails with strings; they become typed errors here.
    tauri::async_runtime::spawn_blocking(move || work(&app).map_err(CommandError::from))
        .await
        .map_err(|e| CommandError::from(format!("background task failed: {e}")))?
}

/// Applies an edit to a clip off the main thread. See `ClipStore::edit` for
/// what happens when the clip changes while the edit runs.
async fn edit_clip(
    app: AppHandle,
    clip_id: u64,
    f: impl Fn(&DecodedAudio) -> Result<DecodedAudio, String> + Send + 'static,
) -> Result<ClipInfo, CommandError> {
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
