pub mod audio;
mod commands;
pub mod error;
mod menu;
pub mod workspace;

use std::sync::Mutex;

use audio::engine::AudioEngine;
use audio::recording::Recorder;
use audio::{ClipStore, Clipboard};
use commands::StartupFiles;
use tauri::Manager;
use workspace::Workspace;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ClipStore::default())
        .manage(Clipboard::default())
        .manage(AudioEngine::new())
        .manage(StartupFiles::from_args())
        .manage(Mutex::new(Recorder::new()))
        .manage(commands::Jobs::default())
        .setup(|app| {
            // Until the user picks a workspace, it lives in their documents.
            let default_root = app
                .path()
                .document_dir()
                .or_else(|_| app.path().home_dir())?
                .join("zwaveEditor");
            let settings_path = app.path().app_config_dir()?.join("settings.json");
            app.manage(Workspace::load(settings_path, default_root));
            #[cfg(desktop)]
            menu::install(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::clips::import_audio,
            commands::clips::get_peaks,
            commands::clips::close_clip,
            commands::clips::take_startup_files,
            commands::transport::set_mix,
            commands::transport::transport_play,
            commands::transport::transport_pause,
            commands::transport::transport_seek,
            commands::transport::transport_set_loop,
            commands::transport::transport_state,
            commands::transport::transport_meter,
            commands::transport::transport_reset_meter,
            commands::exports::measure_loudness,
            commands::editing::delete_range,
            commands::editing::crop_range,
            commands::editing::copy_range,
            commands::editing::paste_range,
            commands::clips::new_blank_clip,
            commands::clips::new_clip_from_clipboard,
            commands::editing::undo_edit,
            commands::editing::redo_edit,
            commands::clips::rename_clip,
            commands::exports::export_tracks,
            commands::exports::export_master,
            commands::exports::render_mix,
            commands::recordings::probe_input_device,
            commands::recordings::start_recording,
            commands::recordings::stop_recording,
            commands::recordings::stop_recording_as_sample,
            commands::recordings::cancel_recording,
            commands::editing::reverse_range,
            commands::editing::invert_range,
            commands::editing::repeat_range,
            commands::editing::fill_range,
            commands::editing::adjust_volume,
            commands::editing::fade_in,
            commands::editing::fade_out,
            commands::editing::adjust_pitch,
            commands::editing::adjust_time,
            commands::editing::stretch_range,
            commands::editing::shift_pitch,
            commands::editing::detect_onsets,
            commands::editing::save_range_as_sample,
            commands::editing::enhance_voice,
            commands::editing::insert_audio_file,
            commands::project::get_workspace,
            commands::project::set_workspace,
            commands::project::list_tunes,
            commands::project::add_tunes,
            commands::project::remove_tune,
            commands::transport::preview_play,
            commands::transport::preview_pause,
            commands::transport::preview_state,
            commands::project::save_project,
            commands::project::list_projects,
            commands::project::open_project,
            commands::project::project_contents,
            commands::project::import_project_track,
            commands::transport::preview_project_track,
            commands::project::export_beats,
            commands::project::import_beats,
            commands::project::read_beats,
            commands::transport::set_master,
            commands::beat::render_pattern,
            commands::beat::render_transition,
            commands::beat::preview_pattern,
            commands::beat::stop_pattern_preview,
            commands::beat::analyze_vocal,
            commands::beat::preview_beat_with_vocal,
            menu::update_menu,
            commands::cancel_job,
            commands::project::autosave_session,
            commands::project::recovery_info,
            commands::project::open_recovery,
            commands::project::clear_recovery,
        ])
        .run(tauri::generate_context!())
        .expect("error while running zwaveEditor");
}
