//! Recording from an input device.

use super::*;

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct InputDeviceInfo {
    pub sample_rate: u32,
    pub channels: usize,
}

#[tauri::command]
pub fn probe_input_device(source: Option<RecordingSource>) -> Result<InputDeviceInfo, CommandError> {
    let format = Recorder::probe(source.unwrap_or_default()).map_err(CommandError::device)?;
    Ok(InputDeviceInfo {
        sample_rate: format.sample_rate,
        channels: format.channel_count,
    })
}

#[tauri::command]
pub fn start_recording(
    recorder: State<Mutex<Recorder>>,
    source: Option<RecordingSource>,
) -> Result<(), CommandError> {
    // Starting fails only on the device's account: missing, busy, or refused.
    recorder.lock().unwrap().start(source.unwrap_or_default()).map_err(CommandError::device)
}

#[tauri::command]
pub fn stop_recording(
    recorder: State<Mutex<Recorder>>,
    store: State<ClipStore>,
) -> Result<ClipInfo, CommandError> {
    let audio = recorder.lock().unwrap().stop()?;
    let name = format!("Recording-{}", std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs());
    let size = audio.channels.iter().map(|ch| ch.len()).sum::<usize>() as u64 * 4; // f32 = 4 bytes
    let id = store.insert(audio, name.clone(), format!("recording://{}", name), size);
    Ok(store.with(id, |entry| clip_info(id, entry))?)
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
pub async fn stop_recording_as_sample(app: AppHandle) -> Result<RecordedSample, CommandError> {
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
