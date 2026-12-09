//! Opening audio as clips, reading their peaks, naming and closing them.

use super::*;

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
pub async fn import_audio(app: AppHandle, path: String, job: Option<u64>) -> Result<ClipInfo, CommandError> {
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
) -> Result<PeakData, CommandError> {
    // Guard against a pathological width; the UI asks for roughly one bucket per pixel.
    let width = width.clamp(1, 8192);

    off_main(app, move |app| {
        let audio = app
            .state::<ClipStore>()
            .audio(clip_id)
            .ok_or_else(|| crate::error::clip_not_open(clip_id))?;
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
) -> Result<ClipInfo, CommandError> {
    if !(seconds > 0.0) {
        return Err("a blank track needs a length".into());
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
    Ok(store.with(id, |entry| clip_info(id, entry))?)
}

/// Opens what is on the clipboard as a new clip of its own.
#[tauri::command]
pub async fn new_clip_from_clipboard(app: AppHandle, name: String) -> Result<ClipInfo, CommandError> {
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

/// Gives a clip a new name, as typed on its track header.
#[tauri::command]
pub fn rename_clip(clip_id: u64, name: String, store: State<ClipStore>) -> Result<ClipInfo, CommandError> {
    let name = name.trim();
    if name.is_empty() {
        return Err("give the track a name".into());
    }
    Ok(store.rename(clip_id, name.to_string(), |entry| clip_info(clip_id, entry))?)
}
