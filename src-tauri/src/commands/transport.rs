//! What plays: the mix, the transport, the master bus, and tune previews.

use super::*;
use super::project::decode_project_track;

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

/// Replaces the whole mix. The UI sends the full track list whenever anything
/// changes, which keeps the two sides from drifting out of step.
#[tauri::command]
pub fn set_mix(
    tracks: Vec<TrackSetting>,
    store: State<ClipStore>,
    engine: State<AudioEngine>,
) -> Result<(), CommandError> {
    let mut resolved = Vec::with_capacity(tracks.len());
    for setting in tracks {
        let audio = store
            .audio(setting.clip_id)
            .ok_or_else(|| crate::error::clip_not_open(setting.clip_id))?;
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

/// Sets the stretch playback loops round; no end means no loop.
#[tauri::command]
pub fn transport_set_loop(start: Option<f64>, end: Option<f64>, engine: State<AudioEngine>) {
    engine.mixer.set_loop(start.zip(end));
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

/// Plays a tune from the tunes folder: resuming it if it is the one already
/// loaded, otherwise starting it from the top.
#[tauri::command]
pub async fn preview_play(app: AppHandle, name: String) -> Result<(), CommandError> {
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
pub async fn preview_project_track(app: AppHandle, name: String, index: usize) -> Result<(), CommandError> {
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

/// The loudness of what is playing, as last measured by the audio callback.
#[tauri::command]
pub fn transport_meter(engine: State<AudioEngine>) -> LoudnessReading {
    engine.mixer.meter.reading()
}

/// Starts the integrated loudness, range and peaks over.
#[tauri::command]
pub fn transport_reset_meter(engine: State<AudioEngine>) {
    engine.mixer.meter.reset();
}

/// Sets the master bus: gain on the summed mix, and whether to limit it.
#[tauri::command]
pub fn set_master(master: MasterBus, engine: State<AudioEngine>) {
    engine.mixer.set_master(master);
}
