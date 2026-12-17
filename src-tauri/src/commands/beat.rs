//! Beat mode: rendering and previewing patterns, and reading a vocal.

use super::*;

/// Renders a step pattern into a new clip, ready to be added as a track. Long
/// patterns take seconds, so this stays off the UI thread.
#[tauri::command]
pub async fn render_pattern(
    app: AppHandle,
    pattern: Pattern,
    name: String,
    job: Option<u64>,
) -> Result<ClipInfo, CommandError> {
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

/// Renders a transition (a snare roll, riser, downlifter or impact) at the
/// session tempo into a new clip, ready to be added as a track.
#[tauri::command]
pub async fn render_transition(
    app: AppHandle,
    kind: crate::audio::transition::Kind,
    bars: u32,
    bpm: f32,
    name: String,
) -> Result<ClipInfo, CommandError> {
    off_main(app, move |app| {
        let audio = crate::audio::transition::render(kind, bars, bpm)?;
        let size = (audio.frame_count() * audio.channel_count() * 4) as u64;
        insert_clip(&app.state(), audio, name.clone(), format!("transition://{name}"), size)
    })
    .await
}

/// Loops a pattern on its own, outside the timeline, so it can be heard while
/// it is edited. Calling it again swaps the loop without restarting it.
/// Starting the loop pauses the session, so the two don't play over each other.
#[tauri::command]
pub async fn preview_pattern(app: AppHandle, pattern: Pattern) -> Result<(), CommandError> {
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
pub async fn analyze_vocal(app: AppHandle, clip_id: u64) -> Result<VocalAnalysis, CommandError> {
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
) -> Result<(), CommandError> {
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
