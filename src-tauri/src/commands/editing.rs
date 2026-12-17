//! Editing a clip's audio: every range edit, copy and paste, undo and redo.

use super::*;
use super::recordings::RecordedSample;
use crate::audio::slice;

/// Removes the selected span, closing the gap.
#[tauri::command]
pub async fn delete_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<f64, CommandError> {
    off_main(app, move |app| {
        let audio = app
            .state::<ClipStore>()
            .audio(clip_id)
            .ok_or_else(|| crate::error::clip_not_open(clip_id))?;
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
) -> Result<ClipInfo, CommandError> {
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

#[tauri::command]
pub fn undo_edit(clip_id: u64, store: State<ClipStore>) -> Result<ClipInfo, CommandError> {
    Ok(store.undo(clip_id, |entry| clip_info(clip_id, entry))?)
}

#[tauri::command]
pub fn redo_edit(clip_id: u64, store: State<ClipStore>) -> Result<ClipInfo, CommandError> {
    Ok(store.redo(clip_id, |entry| clip_info(clip_id, entry))?)
}

#[tauri::command]
pub async fn reverse_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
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
) -> Result<ClipInfo, CommandError> {
    edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::adjust_time(audio, start, end, factor)
    }).await
}

/// Makes the range `factor` times as long, keeping its pitch.
#[tauri::command]
pub async fn stretch_range(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    factor: f64,
    job: Option<u64>,
) -> Result<ClipInfo, CommandError> {
    let (progress, guard) = start_job(&app, job);
    let result = edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::stretch_range(audio, start, end, factor, &progress)
    })
    .await;
    drop(guard);
    result
}

/// Moves the range's pitch by `semitones`, keeping its length.
#[tauri::command]
pub async fn shift_pitch(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    semitones: f64,
    job: Option<u64>,
) -> Result<ClipInfo, CommandError> {
    let (progress, guard) = start_job(&app, job);
    let result = edit_clip(app, clip_id, move |audio| {
        let (start, end) = edit::frame_range(audio, start_secs, end_secs);
        edit::shift_pitch_range(audio, start, end, semitones, &progress)
    })
    .await;
    drop(guard);
    result
}

/// Where the hits in the range start, in seconds from its start: the first
/// is always 0. `sensitivity` runs from 0 (only the biggest) to 1 (every one).
#[tauri::command]
pub async fn detect_onsets(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    sensitivity: f32,
) -> Result<Vec<f64>, CommandError> {
    off_main(app, move |app| {
        let audio = app
            .state::<ClipStore>()
            .audio(clip_id)
            .ok_or_else(|| crate::error::clip_not_open(clip_id))?;
        let (start, end) = edit::frame_range(&audio, start_secs, end_secs);
        if end <= start {
            return Err("nothing is selected".to_string());
        }
        let selected: Vec<Vec<f32>> = audio.channels.iter().map(|c| c[start..end.min(c.len())].to_vec()).collect();
        let rate = audio.sample_rate as f64;
        Ok(slice::detect_onsets(&selected, audio.sample_rate, sensitivity)
            .into_iter()
            .map(|frame| frame as f64 / rate)
            .collect())
    })
    .await
}

/// Saves the range as a sound for pattern rows, as a recorded sample is, so a
/// chopped loop can play its slices.
#[tauri::command]
pub async fn save_range_as_sample(
    app: AppHandle,
    clip_id: u64,
    start_secs: f64,
    end_secs: f64,
    name: String,
) -> Result<RecordedSample, CommandError> {
    off_main(app, move |app| {
        let audio = app
            .state::<ClipStore>()
            .audio(clip_id)
            .ok_or_else(|| crate::error::clip_not_open(clip_id))?;
        let (start, end) = edit::frame_range(&audio, start_secs, end_secs);
        let range = edit::copy_range(&audio, start, end)?;
        let path = workspace::save_sample_as(&app.state::<Workspace>().samples_dir(), &range, &name)?;
        Ok(RecordedSample {
            name: path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            path: path.to_string_lossy().to_string(),
        })
    })
    .await
}

/// Joins a whole audio file onto a clip: after its end, or before its start.
#[tauri::command]
pub async fn insert_audio_file(
    app: AppHandle,
    clip_id: u64,
    path: String,
    at_end: bool,
    job: Option<u64>,
) -> Result<ClipInfo, CommandError> {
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
