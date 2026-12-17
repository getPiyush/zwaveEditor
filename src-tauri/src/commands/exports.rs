//! Writing audio out: tracks and the master mix to files, and stem mixdowns.

use super::*;

/// Writes each clip to its own file in `format` inside `directory`, at its native rate
/// and channel count. Returns the paths written.
#[tauri::command]
pub async fn export_tracks(
    app: AppHandle,
    clip_ids: Vec<u64>,
    directory: String,
    format: ExportFormat,
    job: Option<u64>,
) -> Result<Vec<String>, CommandError> {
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
) -> Result<String, CommandError> {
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
    let (sources, sample_rate) = master_sources(store, tracks)?;

    // Mixing and encoding take roughly as long as each other.
    let rendered =
        export::render_master_fx_with(&sources, sample_rate, master.unwrap_or_default(), &progress.part(0.0, 0.5))?;
    let path_buf = PathBuf::from(&path);
    encode::write_audio_with(&path_buf, &rendered, sample_rate, format, &progress.part(0.5, 1.0))?;
    Ok(path)
}

/// The tracks that sound in the master mix, and the rate to render them at:
/// the highest present, so nothing is downsampled.
fn master_sources(store: &ClipStore, tracks: Vec<TrackSetting>) -> Result<(Vec<export::FxSource>, u32), String> {
    let mut sources = Vec::new();
    let mut sample_rate = 0;
    for setting in tracks {
        if setting.muted {
            continue;
        }
        let audio = store
            .audio(setting.clip_id)
            .ok_or_else(|| crate::error::clip_not_open(setting.clip_id))?;
        sample_rate = sample_rate.max(audio.sample_rate);
        sources.push((audio, setting.gain, start_offset(setting.offset_secs), setting.fx));
    }
    if sources.is_empty() {
        return Err("no tracks are selected for the master".to_string());
    }
    Ok((sources, sample_rate))
}

/// Measures the whole master mix as the master export would write it. With
/// a `target` in LUFS, also finds the master gain that reaches it.
#[tauri::command]
pub async fn measure_loudness(
    app: AppHandle,
    tracks: Vec<TrackSetting>,
    master: Option<MasterBus>,
    target: Option<f32>,
    job: Option<u64>,
) -> Result<LoudnessReport, CommandError> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        measure_loudness_blocking(&app.state(), tracks, master.unwrap_or_default(), target, &progress)
    })
    .await
}

/// How often the loudness graph takes a reading, in seconds.
const CURVE_STEP: f64 = 0.5;

fn measure_loudness_blocking(
    store: &ClipStore,
    tracks: Vec<TrackSetting>,
    master: MasterBus,
    target: Option<f32>,
    progress: &Progress,
) -> Result<LoudnessReport, String> {
    let (sources, sample_rate) = master_sources(store, tracks)?;
    let (mix_end, measure_end) = if target.is_some() { (0.5, 0.65) } else { (0.8, 1.0) };
    let [left, right] = export::mix_fx_with(&sources, sample_rate, &progress.part(0.0, mix_end))?;
    let (reading, curve) = loudness::measure_mix(
        &left,
        &right,
        sample_rate,
        master,
        Some(CURVE_STEP),
        true,
        &progress.part(mix_end, measure_end),
    )?;
    let matched = match target {
        Some(target) if target.is_finite() => loudness::match_gain(
            &left,
            &right,
            sample_rate,
            master,
            target.clamp(-40.0, 0.0),
            &progress.part(measure_end, 1.0),
        )?,
        _ => None,
    };
    Ok(LoudnessReport { reading, curve, curve_step: CURVE_STEP, matched })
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
) -> Result<ClipInfo, CommandError> {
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
            .ok_or_else(|| crate::error::clip_not_open(setting.clip_id))?;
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
