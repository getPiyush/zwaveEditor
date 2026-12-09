pub mod audio;
mod commands;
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
            commands::import_audio,
            commands::get_peaks,
            commands::close_clip,
            commands::take_startup_files,
            commands::set_mix,
            commands::transport_play,
            commands::transport_pause,
            commands::transport_seek,
            commands::transport_state,
            commands::delete_range,
            commands::crop_range,
            commands::copy_range,
            commands::paste_range,
            commands::new_blank_clip,
            commands::new_clip_from_clipboard,
            commands::undo_edit,
            commands::redo_edit,
            commands::rename_clip,
            commands::export_tracks,
            commands::export_master,
            commands::render_mix,
            commands::probe_input_device,
            commands::start_recording,
            commands::stop_recording,
            commands::stop_recording_as_sample,
            commands::cancel_recording,
            commands::reverse_range,
            commands::invert_range,
            commands::repeat_range,
            commands::fill_range,
            commands::adjust_volume,
            commands::fade_in,
            commands::fade_out,
            commands::adjust_pitch,
            commands::adjust_time,
            commands::enhance_voice,
            commands::insert_audio_file,
            commands::get_workspace,
            commands::set_workspace,
            commands::list_tunes,
            commands::add_tunes,
            commands::remove_tune,
            commands::preview_play,
            commands::preview_pause,
            commands::preview_state,
            commands::save_project,
            commands::list_projects,
            commands::open_project,
            commands::project_contents,
            commands::import_project_track,
            commands::preview_project_track,
            commands::export_beats,
            commands::import_beats,
            commands::read_beats,
            commands::set_master,
            commands::render_pattern,
            commands::preview_pattern,
            commands::stop_pattern_preview,
            commands::analyze_vocal,
            commands::preview_beat_with_vocal,
            menu::update_menu,
            commands::cancel_job,
            commands::autosave_session,
            commands::recovery_info,
            commands::open_recovery,
            commands::clear_recovery,
        ])
        .run(tauri::generate_context!())
        .expect("error while running zwaveEditor");
}
