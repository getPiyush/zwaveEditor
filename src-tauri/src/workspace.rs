//! The workspace: one folder on disk that holds the quick-tunes library and
//! saved projects.
//!
//! ```text
//! <workspace>/
//!   tunes/                    files added to the quick-tunes panel
//!   projects/<name>/
//!     project.json            the track list and mixer settings
//!     audio/track-01.wav      each track's audio, edits included
//!     audio/stem-01-track-01.wav  the tracks inside each stem
//!   .recovery/session/        the last autosave of unsaved work (see `write_recovery`)
//! ```
//!
//! A stem is a track made by mixing other tracks together. The stem's own
//! mixdown is saved like any track; the tracks it was made from are saved
//! with it, so it can be opened and changed again.
//!
//! A project's beats can also be exported on their own as one JSON file (see
//! `BeatsFile`) and imported again, here or on another machine.
//!
//! Folders are created the first time something is written to them, so merely
//! pointing at a workspace leaves the disk alone.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::audio::decode::DecodedAudio;
use crate::audio::export::{self, BitDepth};
use crate::audio::fx::TrackFx;
use crate::audio::progress::Progress;
use crate::audio::pattern::Pattern;

const TUNES_DIR: &str = "tunes";
const PROJECTS_DIR: &str = "projects";
const SAMPLES_DIR: &str = "samples";
const PROJECT_FILE: &str = "project.json";
const PROJECT_VERSION: u32 = 1;
const RECOVERY_DIR: &str = ".recovery";
const RECOVERY_SESSION: &str = "session";
const RECOVERY_META: &str = "recovery.json";

#[derive(Default, Serialize, Deserialize)]
struct Settings {
    /// The folder the user chose, or `None` to use the default.
    workspace: Option<PathBuf>,
}

/// Where the workspace is. The choice is remembered in a small settings file;
/// until one is made, a default folder is used.
pub struct Workspace {
    settings_path: PathBuf,
    default_root: PathBuf,
    custom_root: Mutex<Option<PathBuf>>,
}

impl Workspace {
    /// Reads the remembered choice, if there is one.
    pub fn load(settings_path: PathBuf, default_root: PathBuf) -> Self {
        let settings: Settings = std::fs::read_to_string(&settings_path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Workspace {
            settings_path,
            default_root,
            custom_root: Mutex::new(settings.workspace),
        }
    }

    pub fn root(&self) -> PathBuf {
        self.custom_root
            .lock()
            .unwrap()
            .clone()
            .unwrap_or_else(|| self.default_root.clone())
    }

    pub fn default_root(&self) -> &Path {
        &self.default_root
    }

    pub fn is_default(&self) -> bool {
        self.custom_root.lock().unwrap().is_none()
    }

    /// Points the workspace at `root`, or back at the default with `None`, and
    /// remembers the choice. Nothing is moved: each folder keeps its own
    /// tunes and projects.
    pub fn set_root(&self, root: Option<PathBuf>) -> Result<(), String> {
        if let Some(root) = &root {
            if !root.is_absolute() {
                return Err("the workspace must be an absolute path".to_string());
            }
            std::fs::create_dir_all(root)
                .map_err(|e| format!("could not use that folder as a workspace: {e}"))?;
        }

        let settings = Settings { workspace: root };
        if let Some(parent) = self.settings_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("could not save the workspace setting: {e}"))?;
        }
        let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
        std::fs::write(&self.settings_path, text)
            .map_err(|e| format!("could not save the workspace setting: {e}"))?;

        *self.custom_root.lock().unwrap() = settings.workspace;
        Ok(())
    }

    pub fn tunes_dir(&self) -> PathBuf {
        self.root().join(TUNES_DIR)
    }

    pub fn projects_dir(&self) -> PathBuf {
        self.root().join(PROJECTS_DIR)
    }

    pub fn samples_dir(&self) -> PathBuf {
        self.root().join(SAMPLES_DIR)
    }

    /// Where unsaved work is autosaved. Hidden, and outside `projects/`, so it
    /// never shows up as a project.
    pub fn recovery_dir(&self) -> PathBuf {
        self.root().join(RECOVERY_DIR)
    }
}

/// Writes a recorded sound under the next free "Recording N.wav" name.
pub fn save_sample(samples_dir: &Path, audio: &DecodedAudio) -> Result<PathBuf, String> {
    save_sample_as(samples_dir, audio, "Recording")
}

/// `save_sample`, named "`stem` 1.wav", "`stem` 2.wav" and so on. Characters
/// a file name can't hold become spaces.
pub fn save_sample_as(samples_dir: &Path, audio: &DecodedAudio, stem: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(samples_dir)
        .map_err(|e| format!("could not create the samples folder: {e}"))?;
    let stem: String = stem
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { ' ' } else { c })
        .collect();
    let stem = match stem.trim() {
        "" => "Sample",
        trimmed => trimmed,
    };
    let path = (1u32..)
        .map(|n| samples_dir.join(format!("{stem} {n}.wav")))
        .find(|path| !path.exists())
        .ok_or_else(|| "the samples folder is full".to_string())?;
    // Float keeps the samples exactly as they are in memory.
    export::write_wav(&path, &audio.channels, audio.sample_rate, BitDepth::Float32)?;
    Ok(path)
}

/// One file in the quick-tunes library.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct TuneInfo {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
}

/// Every tune in `tunes_dir`, by name. A folder that does not exist yet is
/// simply an empty library.
pub fn list_tunes(tunes_dir: &Path) -> Vec<TuneInfo> {
    let Ok(entries) = std::fs::read_dir(tunes_dir) else {
        return Vec::new();
    };

    let mut tunes: Vec<TuneInfo> = entries
        .flatten()
        .filter_map(|entry| {
            let metadata = entry.metadata().ok()?;
            let name = entry.file_name().to_str()?.to_string();
            if !metadata.is_file() || name.starts_with('.') {
                return None;
            }
            Some(TuneInfo {
                name,
                path: entry.path().to_string_lossy().to_string(),
                size_bytes: metadata.len(),
            })
        })
        .collect();

    tunes.sort_by_key(|tune| tune.name.to_lowercase());
    tunes
}

/// Copies `source` into the library, creating the folder if need be. A file
/// that is already there is left alone; a different file with the same name
/// is kept alongside it as `name-2.ext`.
pub fn add_tune(tunes_dir: &Path, source: &Path) -> Result<PathBuf, String> {
    let name = source
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "that file has no usable name".to_string())?;
    let size = std::fs::metadata(source)
        .map_err(|e| format!("could not read {name}: {e}"))?
        .len();

    std::fs::create_dir_all(tunes_dir)
        .map_err(|e| format!("could not create the tunes folder: {e}"))?;

    let target = tunes_dir.join(name);
    if let Ok(existing) = std::fs::metadata(&target) {
        if existing.len() == size {
            return Ok(target);
        }
    }

    let target = unique_path(target);
    std::fs::copy(source, &target).map_err(|e| format!("could not copy {name}: {e}"))?;
    Ok(target)
}

/// Resolves a tune's name to its file, refusing anything that is not a plain
/// file name — the name comes from the UI and must not escape the folder.
pub fn tune_path(tunes_dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !is_plain_name(name) {
        return Err(format!("{name:?} is not a tune name"));
    }
    let path = tunes_dir.join(name);
    if !path.is_file() {
        return Err(format!("{name} is no longer in the tunes folder"));
    }
    Ok(path)
}

/// Deletes a tune's file from the library.
pub fn remove_tune(tunes_dir: &Path, name: &str) -> Result<(), String> {
    let path = tune_path(tunes_dir, name)?;
    std::fs::remove_file(path).map_err(|e| format!("could not remove {name}: {e}"))
}

/// One track as a project file records it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ProjectTrack {
    pub name: String,
    /// The track's audio, relative to the project folder.
    pub file: String,
    pub gain: f32,
    pub muted: bool,
    pub soloed: bool,
    pub in_master: bool,
    pub offset_secs: f64,
    /// The pattern this track was rendered from, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern_id: Option<String>,
    /// Reverb, delay, wet and dry, if the track has any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fx: Option<TrackFx>,
    /// The stem this track is the mixdown of, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stem_id: Option<String>,
}

/// A stem kept in a project: the tracks its track was mixed from. Offsets are
/// from the start of the stem. A track inside may be a stem itself.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ProjectStem {
    pub id: String,
    pub name: String,
    pub tracks: Vec<ProjectTrack>,
}

/// A stem being saved: its tracks, each with the audio to write.
pub struct StemToSave {
    pub id: String,
    pub name: String,
    pub tracks: Vec<(ProjectTrack, Arc<DecodedAudio>)>,
}

/// A pattern kept in a project. The grid belongs to the UI, so it is stored as
/// it came, row ids and all.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct SavedPattern {
    pub id: String,
    pub name: String,
    /// Kept as raw JSON so a field this version doesn't know survives a save;
    /// to the UI it is a `Pattern`.
    #[cfg_attr(test, ts(as = "crate::audio::pattern::Pattern"))]
    pub pattern: serde_json::Value,
}

/// A named point on the timeline where a section of the song starts, such
/// as Intro, Build or Drop. A section runs on to the next marker.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Marker {
    pub id: String,
    pub name: String,
    pub start_secs: f64,
}

#[derive(Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ProjectFile {
    pub version: u32,
    /// Seconds since the Unix epoch.
    pub saved_at: u64,
    pub tracks: Vec<ProjectTrack>,
    /// Every pattern made in the project; projects saved before these existed have none.
    #[serde(default)]
    pub patterns: Vec<SavedPattern>,
    /// Every stem in the project, nested ones included. Projects saved before
    /// stems existed have none, and older versions of the app skip them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stems: Vec<ProjectStem>,
    /// The song's sections. Projects saved before markers existed have none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional, as = "Option<Vec<Marker>>"))]
    pub markers: Vec<Marker>,
}

/// A saved project, as the open dialog lists it.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub name: String,
    pub track_count: usize,
    pub saved_at: u64,
}

/// Turns what the user typed into a folder name, or fails if nothing usable
/// is left.
pub fn project_dir_name(name: &str) -> Result<String, String> {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if cleaned.is_empty() {
        return Err("give the project a name".to_string());
    }
    Ok(cleaned.to_string())
}

/// Writes a project: its settings, and every track's audio as it stands, edits
/// included. `file` on each track is filled in here. Saving over an existing
/// project replaces it only once the new one is completely written.
pub fn save_project(
    projects_dir: &Path,
    name: &str,
    tracks: Vec<(ProjectTrack, Arc<DecodedAudio>)>,
    patterns: Vec<SavedPattern>,
) -> Result<PathBuf, String> {
    save_project_with_stems(projects_dir, name, tracks, patterns, Vec::new(), Vec::new(), &Progress::none())
}

/// `save_project`, also writing the tracks inside each stem.
pub fn save_project_with_stems(
    projects_dir: &Path,
    name: &str,
    tracks: Vec<(ProjectTrack, Arc<DecodedAudio>)>,
    patterns: Vec<SavedPattern>,
    stems: Vec<StemToSave>,
    markers: Vec<Marker>,
    progress: &Progress,
) -> Result<PathBuf, String> {
    if tracks.is_empty() && patterns.is_empty() {
        return Err("there are no tracks to save".to_string());
    }
    let dir_name = project_dir_name(name)?;
    let target = projects_dir.join(&dir_name);
    let staging = projects_dir.join(format!(".{dir_name}.saving"));

    if staging.exists() {
        std::fs::remove_dir_all(&staging).map_err(|e| format!("could not save: {e}"))?;
    }
    std::fs::create_dir_all(staging.join("audio"))
        .map_err(|e| format!("could not create the project folder: {e}"))?;

    let written = write_project(&staging, tracks, patterns, stems, markers, progress).and_then(|()| {
        if target.exists() {
            std::fs::remove_dir_all(&target)
                .map_err(|e| format!("could not replace the old project: {e}"))?;
        }
        std::fs::rename(&staging, &target).map_err(|e| format!("could not save: {e}"))
    });

    if written.is_err() {
        let _ = std::fs::remove_dir_all(&staging);
    }
    written.map(|()| target)
}

fn write_project(
    dir: &Path,
    tracks: Vec<(ProjectTrack, Arc<DecodedAudio>)>,
    patterns: Vec<SavedPattern>,
    stems: Vec<StemToSave>,
    markers: Vec<Marker>,
    progress: &Progress,
) -> Result<(), String> {
    // Each track's share of the bar is its share of all the audio written.
    let frames = |list: &[(ProjectTrack, Arc<DecodedAudio>)]| -> usize {
        list.iter().map(|(_, audio)| audio.frame_count().max(1)).sum()
    };
    let total = (frames(&tracks) + stems.iter().map(|s| frames(&s.tracks)).sum::<usize>()).max(1);
    let mut written = 0usize;
    let mut write = |prefix: &str, list: Vec<(ProjectTrack, Arc<DecodedAudio>)>| {
        let size = frames(&list);
        let part = progress.part(written as f32 / total as f32, (written + size) as f32 / total as f32);
        written += size;
        write_tracks(dir, prefix, list, &part)
    };
    let saved = write("audio/track", tracks)?;
    let stems = stems
        .into_iter()
        .enumerate()
        .map(|(index, stem)| {
            let prefix = format!("audio/stem-{:02}-track", index + 1);
            Ok(ProjectStem {
                id: stem.id,
                name: stem.name,
                tracks: write(&prefix, stem.tracks)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let project = ProjectFile {
        version: PROJECT_VERSION,
        saved_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        tracks: saved,
        patterns,
        stems,
        markers,
    };
    let text = serde_json::to_string_pretty(&project).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(PROJECT_FILE), text)
        .map_err(|e| format!("could not write the project file: {e}"))
}

/// Writes each track's audio as `<prefix>-NN.wav`, filling in `file`.
fn write_tracks(
    dir: &Path,
    prefix: &str,
    tracks: Vec<(ProjectTrack, Arc<DecodedAudio>)>,
    progress: &Progress,
) -> Result<Vec<ProjectTrack>, String> {
    let count = tracks.len();
    let mut saved = Vec::with_capacity(count);
    for (index, (mut track, audio)) in tracks.into_iter().enumerate() {
        track.file = format!("{prefix}-{:02}.wav", index + 1);
        // Float keeps the samples exactly as they are in memory.
        export::write_wav_with(
            &dir.join(&track.file),
            &audio.channels,
            audio.sample_rate,
            BitDepth::Float32,
            &progress.share(index, count),
        )
        .map_err(|e| if crate::audio::progress::is_cancelled(&e) { e } else { format!("{}: {e}", track.name) })?;
        saved.push(track);
    }
    Ok(saved)
}

/// What a beats file says it is, so any other JSON is turned away.
pub const BEATS_FORMAT: &str = "zwaveEditor beats";
const BEATS_VERSION: u32 = 1;
/// A beats file is only grids and settings; anything this big is something else.
const MAX_BEATS_FILE_BYTES: u64 = 20 * 1024 * 1024;

/// One pattern track in a beats file: where it sits and how it is mixed. Its
/// audio is not stored; it is rendered again from its pattern.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct BeatTrack {
    pub name: String,
    pub pattern_id: String,
    pub gain: f32,
    pub muted: bool,
    pub soloed: bool,
    pub in_master: bool,
    pub offset_secs: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fx: Option<TrackFx>,
}

/// A project's beats as one JSON file: every pattern, and the tracks made from
/// them. Tracks of plain audio are left out, so the file stays small and can
/// be shared or kept in version control.
#[derive(Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct BeatsFile {
    pub format: String,
    pub version: u32,
    pub name: String,
    /// Seconds since the Unix epoch.
    pub exported_at: u64,
    pub tracks: Vec<BeatTrack>,
    pub patterns: Vec<SavedPattern>,
}

/// Writes a project's beats to `path` as JSON.
pub fn export_beats(
    path: &Path,
    name: &str,
    tracks: Vec<BeatTrack>,
    patterns: Vec<SavedPattern>,
) -> Result<(), String> {
    if patterns.is_empty() {
        return Err("there are no beats to export".to_string());
    }
    let file = BeatsFile {
        format: BEATS_FORMAT.to_string(),
        version: BEATS_VERSION,
        name: name.trim().to_string(),
        exported_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        tracks,
        patterns,
    };
    check_beats(&file)?;
    let text = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("could not write the beats file: {e}"))
}

/// Reads a beats file, checking that every grid in it can be played.
pub fn import_beats(path: &Path) -> Result<BeatsFile, String> {
    let size = std::fs::metadata(path)
        .map_err(|e| format!("could not read the beats file: {e}"))?
        .len();
    if size > MAX_BEATS_FILE_BYTES {
        return Err("that file is too big to be a beats file".to_string());
    }
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("could not read the beats file: {e}"))?;
    let file: BeatsFile = serde_json::from_str(&text)
        .map_err(|e| format!("that is not a zwaveEditor beats file: {e}"))?;
    if file.format != BEATS_FORMAT {
        return Err("that is not a zwaveEditor beats file".to_string());
    }
    if file.version > BEATS_VERSION {
        return Err("this file was exported by a newer version of zwaveEditor".to_string());
    }
    check_beats(&file)?;
    Ok(file)
}

/// Every pattern must be a grid the renderer accepts, and every track must
/// point at one of them.
fn check_beats(file: &BeatsFile) -> Result<(), String> {
    for saved in &file.patterns {
        serde_json::from_value::<Pattern>(saved.pattern.clone())
            .map_err(|e| format!("{}: the pattern is damaged: {e}", saved.name))?;
    }
    for track in &file.tracks {
        if !file.patterns.iter().any(|p| p.id == track.pattern_id) {
            return Err(format!("{}: its pattern is missing from the file", track.name));
        }
    }
    Ok(())
}

/// Every project in `projects_dir`, most recently saved first.
pub fn list_projects(projects_dir: &Path) -> Vec<ProjectSummary> {
    let Ok(entries) = std::fs::read_dir(projects_dir) else {
        return Vec::new();
    };

    let mut projects: Vec<ProjectSummary> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_str()?.to_string();
            if name.starts_with('.') {
                return None;
            }
            let project = read_project_file(&entry.path()).ok()?;
            Some(ProjectSummary {
                name,
                track_count: project.tracks.len(),
                saved_at: project.saved_at,
            })
        })
        .collect();

    projects.sort_by(|a, b| b.saved_at.cmp(&a.saved_at).then_with(|| a.name.cmp(&b.name)));
    projects
}

/// Reads a project's settings. Returns them with the folder its audio files
/// are relative to.
pub fn read_project(projects_dir: &Path, name: &str) -> Result<(ProjectFile, PathBuf), String> {
    if !is_plain_name(name) {
        return Err(format!("{name:?} is not a project name"));
    }
    let dir = projects_dir.join(name);
    let project = read_project_file(&dir)?;
    let stem_tracks = project.stems.iter().flat_map(|stem| &stem.tracks);
    if project.tracks.iter().chain(stem_tracks).any(|track| !is_inside(&track.file)) {
        return Err("the project file points outside its own folder".to_string());
    }
    Ok((project, dir))
}

fn read_project_file(dir: &Path) -> Result<ProjectFile, String> {
    let text = std::fs::read_to_string(dir.join(PROJECT_FILE))
        .map_err(|e| format!("could not read the project: {e}"))?;
    let project: ProjectFile =
        serde_json::from_str(&text).map_err(|e| format!("the project file is damaged: {e}"))?;
    if project.version > PROJECT_VERSION {
        return Err("this project was saved by a newer version of zwaveEditor".to_string());
    }
    Ok(project)
}

/// True for a single ordinary path component: no separators, no `..`.
fn is_plain_name(name: &str) -> bool {
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
}

/// True for a relative path that stays below where it starts.
fn is_inside(relative: &str) -> bool {
    let mut components = Path::new(relative).components().peekable();
    components.peek().is_some() && components.all(|c| matches!(c, Component::Normal(_)))
}

/// Never silently overwrite: `loop.mp3` becomes `loop-2.mp3` if it is taken.
fn unique_path(candidate: PathBuf) -> PathBuf {
    if !candidate.exists() {
        return candidate;
    }
    let stem = candidate
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("tune")
        .to_string();
    let extension = candidate
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    let parent = candidate.parent().map(Path::to_path_buf).unwrap_or_default();

    for suffix in 2..1000 {
        let next = parent.join(format!("{stem}-{suffix}{extension}"));
        if !next.exists() {
            return next;
        }
    }
    candidate
}

/// What the recovery copy says about itself, beside its project file.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryMeta {
    /// The project the session was opened from or saved as, if any.
    project_name: Option<String>,
}

/// An autosave waiting to be restored, as the launch prompt describes it.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RecoveryInfo {
    pub project_name: Option<String>,
    /// Seconds since the Unix epoch.
    pub saved_at: u64,
    pub track_count: usize,
}

/// A track for the recovery copy. `key` names its audio file, so it must
/// change whenever the audio does (clip id and version, say).
pub struct RecoveryTrack {
    pub track: ProjectTrack,
    pub audio: Arc<DecodedAudio>,
    pub key: String,
}

pub struct RecoveryStem {
    pub id: String,
    pub name: String,
    pub tracks: Vec<RecoveryTrack>,
}

/// Autosaves the session into `recovery_dir`, in the same layout as a project
/// so it opens the same way.
///
/// Unlike `save_project`, audio files are named by `RecoveryTrack::key` and
/// kept between autosaves: a file already on disk is not written again, so an
/// autosave after a gain change rewrites only the project file. The project
/// file is replaced last, by rename, so a crash mid-way leaves the previous
/// autosave whole. Audio nothing points at any more is removed afterwards.
pub fn write_recovery(
    recovery_dir: &Path,
    project_name: Option<String>,
    tracks: Vec<RecoveryTrack>,
    patterns: Vec<SavedPattern>,
    stems: Vec<RecoveryStem>,
    markers: Vec<Marker>,
) -> Result<(), String> {
    let dir = recovery_dir.join(RECOVERY_SESSION);
    let audio_dir = dir.join("audio");
    std::fs::create_dir_all(&audio_dir)
        .map_err(|e| format!("could not create the recovery folder: {e}"))?;

    let mut referenced = HashSet::new();
    let mut place = |list: Vec<RecoveryTrack>| -> Result<Vec<ProjectTrack>, String> {
        list.into_iter()
            .map(|RecoveryTrack { mut track, audio, key }| {
                let file_name = format!("{key}.wav");
                let path = audio_dir.join(&file_name);
                if !path.exists() {
                    let partial = audio_dir.join(format!(".{file_name}.partial"));
                    export::write_wav(&partial, &audio.channels, audio.sample_rate, BitDepth::Float32)
                        .map_err(|e| format!("{}: {e}", track.name))?;
                    std::fs::rename(&partial, &path).map_err(|e| format!("could not autosave: {e}"))?;
                }
                track.file = format!("audio/{file_name}");
                referenced.insert(file_name);
                Ok(track)
            })
            .collect()
    };
    let tracks = place(tracks)?;
    let stems = stems
        .into_iter()
        .map(|stem| Ok(ProjectStem { id: stem.id, name: stem.name, tracks: place(stem.tracks)? }))
        .collect::<Result<Vec<_>, String>>()?;

    let project = ProjectFile {
        version: PROJECT_VERSION,
        saved_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        tracks,
        patterns,
        stems,
        markers,
    };
    let meta = RecoveryMeta { project_name };
    write_replacing(&dir.join(RECOVERY_META), &serde_json::to_string_pretty(&meta).map_err(|e| e.to_string())?)?;
    write_replacing(&dir.join(PROJECT_FILE), &serde_json::to_string_pretty(&project).map_err(|e| e.to_string())?)?;

    if let Ok(entries) = std::fs::read_dir(&audio_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !referenced.contains(&name) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

/// Writes `text` to `path` through a temporary file and a rename, so a reader
/// sees either the old file or the new one, never half of one.
fn write_replacing(path: &Path, text: &str) -> Result<(), String> {
    let mut partial = path.as_os_str().to_owned();
    partial.push(".partial");
    let partial = PathBuf::from(partial);
    std::fs::write(&partial, text).map_err(|e| format!("could not autosave: {e}"))?;
    std::fs::rename(&partial, path).map_err(|e| format!("could not autosave: {e}"))
}

/// The autosave in `recovery_dir`, if there is one that can be read.
pub fn recovery_info(recovery_dir: &Path) -> Option<RecoveryInfo> {
    let dir = recovery_dir.join(RECOVERY_SESSION);
    let project = read_project_file(&dir).ok()?;
    let meta: RecoveryMeta = std::fs::read_to_string(dir.join(RECOVERY_META))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    Some(RecoveryInfo {
        project_name: meta.project_name,
        saved_at: project.saved_at,
        track_count: project.tracks.len(),
    })
}

/// Reads the autosave like `read_project` reads a project.
pub fn read_recovery(recovery_dir: &Path) -> Result<(ProjectFile, PathBuf), String> {
    read_project(recovery_dir, RECOVERY_SESSION)
}

/// Throws the autosave away, once the work it holds was saved or discarded.
pub fn clear_recovery(recovery_dir: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(recovery_dir.join(RECOVERY_SESSION)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("could not clear the autosave: {e}")),
    }
}

#[cfg(test)]
mod marker_tests {
    use super::*;

    #[test]
    fn markers_are_saved_and_old_projects_open_without_them() {
        let old = r#"{"version": 1, "savedAt": 0, "tracks": []}"#;
        let project: ProjectFile = serde_json::from_str(old).unwrap();
        assert!(project.markers.is_empty());

        let marker = Marker { id: "m1".into(), name: "Drop".into(), start_secs: 32.0 };
        let project = ProjectFile { markers: vec![marker.clone()], ..project };
        let text = serde_json::to_string(&project).unwrap();
        assert!(text.contains("\"startSecs\":32.0"));
        let back: ProjectFile = serde_json::from_str(&text).unwrap();
        assert_eq!(back.markers, vec![marker]);
    }
}

#[cfg(test)]
mod sample_tests {
    use super::*;

    #[test]
    fn samples_are_named_after_what_they_hold_and_never_overwrite() {
        let dir = std::env::temp_dir().join(format!("zwave-samples-{}", std::process::id()));
        let audio = crate::audio::edit::silence(100, 44_100, 2);
        let first = save_sample_as(&dir, &audio, "Drum loop: chop").unwrap();
        let second = save_sample_as(&dir, &audio, "Drum loop: chop").unwrap();
        assert_eq!(first.file_name().unwrap(), "Drum loop  chop 1.wav");
        assert_eq!(second.file_name().unwrap(), "Drum loop  chop 2.wav");
        assert_eq!(save_sample_as(&dir, &audio, "  ").unwrap().file_name().unwrap(), "Sample 1.wav");
        assert_eq!(save_sample(&dir, &audio).unwrap().file_name().unwrap(), "Recording 1.wav");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
