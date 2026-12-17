//! The workspace: its tunes, saving and opening projects, autosave, and beats files.

use super::*;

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
) -> Result<WorkspaceInfo, CommandError> {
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
pub async fn add_tunes(app: AppHandle, paths: Vec<String>) -> Result<AddedTunes, CommandError> {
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
) -> Result<Vec<TuneInfo>, CommandError> {
    let tunes_dir = workspace.tunes_dir();
    if engine.mixer.preview_name().as_deref() == Some(name.as_str()) {
        engine.mixer.clear_preview();
    }
    workspace::remove_tune(&tunes_dir, &name)?;
    Ok(workspace::list_tunes(&tunes_dir))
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
    pub markers: Vec<workspace::Marker>,
}

/// Saves the session into the workspace as a project. Returns its folder.
#[tauri::command]
pub async fn save_project(
    app: AppHandle,
    name: String,
    tracks: Vec<ProjectTrackSetting>,
    patterns: Vec<SavedPattern>,
    stems: Option<Vec<StemSetting>>,
    markers: Option<Vec<workspace::Marker>>,
    job: Option<u64>,
) -> Result<String, CommandError> {
    let (progress, guard) = start_job(&app, job);
    off_main(app, move |app| {
        let _guard = guard;
        let markers = markers.unwrap_or_default();
        save_project_blocking(name, tracks, patterns, stems, markers, &app.state(), &app.state(), &progress)
    })
    .await
}

fn save_project_blocking(
    name: String,
    tracks: Vec<ProjectTrackSetting>,
    patterns: Vec<SavedPattern>,
    stems: Option<Vec<StemSetting>>,
    markers: Vec<workspace::Marker>,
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
        markers,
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
    markers: Option<Vec<workspace::Marker>>,
) -> Result<(), CommandError> {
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
            markers.unwrap_or_default(),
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
pub async fn open_recovery(app: AppHandle) -> Result<OpenedProject, CommandError> {
    off_main(app, move |app| {
        let read = workspace::read_recovery(&app.state::<Workspace>().recovery_dir());
        open_project_from(read, &app.state(), &Progress::none())
    })
    .await
}

/// Throws the autosave away: the work was saved, or the user chose to discard it.
#[tauri::command]
pub async fn clear_recovery(app: AppHandle) -> Result<(), CommandError> {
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
pub async fn open_project(app: AppHandle, name: String, job: Option<u64>) -> Result<OpenedProject, CommandError> {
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
    let markers = project.markers;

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

    Ok(OpenedProject { tracks, patterns, stems, markers })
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
pub fn project_contents(name: String, workspace: State<Workspace>) -> Result<ProjectContents, CommandError> {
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
pub async fn import_project_track(app: AppHandle, name: String, index: usize) -> Result<OpenedTrack, CommandError> {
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

pub(super) fn decode_project_track(dir: &Path, track: ProjectTrack, progress: &Progress) -> Result<LoadedTrack, String> {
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
) -> Result<(), CommandError> {
    Ok(workspace::export_beats(Path::new(&path), &name, tracks, patterns)?)
}

/// Reads a beats file without rendering anything, so beats can be picked from it.
#[tauri::command]
pub fn read_beats(path: String) -> Result<workspace::BeatsFile, CommandError> {
    Ok(workspace::import_beats(Path::new(&path))?)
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
pub async fn import_beats(app: AppHandle, path: String) -> Result<ImportedBeats, CommandError> {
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
