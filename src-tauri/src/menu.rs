//! The native menu bar: File, Edit, View, Transport and Window.
//!
//! The menu only names commands. Choosing one sends its id to the UI as a
//! `menu` event, and the UI runs it exactly as it would from the keyboard. The
//! UI in turn tells the menu which items apply right now, and what Undo and
//! Redo would do (`update_menu`).
//!
//! Cut, Copy, Paste and Select All are the system's own items, so they act on
//! whatever has focus: text in a field, or, through the UI's own key handling,
//! the selected audio, just as before the menu existed.

use serde::Deserialize;
use tauri::menu::{
    IsMenuItem, Menu, MenuBuilder, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu, SubmenuBuilder,
};
use tauri::{App, AppHandle, Emitter, Manager, Runtime};

/// Quit asks the window to close, so the UI can check for unsaved work first.
/// The system's own Quit would end the app on the spot.
const QUIT_ID: &str = "quit-with-check";

/// The event the UI listens on for menu choices.
const MENU_EVENT: &str = "menu";

/// One custom item: its id (what the UI runs), its label, and its shortcut.
struct Item(&'static str, &'static str, Option<&'static str>);

fn items<R: Runtime>(app: &App<R>, list: &[Item]) -> tauri::Result<Vec<MenuItem<R>>> {
    list.iter()
        .map(|Item(id, text, accelerator)| MenuItem::with_id(app, *id, *text, true, *accelerator))
        .collect()
}

fn submenu<R: Runtime>(app: &App<R>, title: &str, groups: &[&[&dyn IsMenuItem<R>]]) -> tauri::Result<Submenu<R>> {
    let mut builder = SubmenuBuilder::new(app, title);
    for (index, group) in groups.iter().enumerate() {
        if index > 0 {
            builder = builder.separator();
        }
        builder = builder.items(group);
    }
    builder.build()
}

/// Puts the menu bar on the app and routes its choices to the UI.
pub fn install<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    let name = app.package_info().name.clone();
    let quit = MenuItem::with_id(app, QUIT_ID, format!("Quit {name}"), true, Some("CmdOrCtrl+Q"))?;

    let file = items(
        app,
        &[
            Item("add-track", "Add Track…", None),
            Item("open", "Open Project…", Some("CmdOrCtrl+O")),
            Item("save", "Save", Some("CmdOrCtrl+S")),
            Item("save-as", "Save As…", Some("CmdOrCtrl+Shift+S")),
            Item("export", "Export…", Some("CmdOrCtrl+E")),
            Item("close-all", "Close All", None),
        ],
    )?;
    let [add_track, open, save, save_as, export, close_all] = &file[..] else { unreachable!() };

    let history = items(app, &[Item("undo", "Undo", Some("CmdOrCtrl+Z")), Item("redo", "Redo", Some("CmdOrCtrl+Shift+Z"))])?;
    let selection = items(
        app,
        &[
            Item("delete", "Delete Selection", None),
            Item("crop", "Crop to Selection", None),
            Item("repeat", "Repeat…", Some("CmdOrCtrl+R")),
            Item("adjust", "Adjust…", None),
        ],
    )?;
    let view = items(
        app,
        &[
            Item("zoom-in", "Zoom In", None),
            Item("zoom-out", "Zoom Out", None),
            Item("fit", "Fit Session", None),
            Item("tunes", "Quick Tunes", None),
            Item("transport-panel", "Transport Panel", None),
        ],
    )?;
    let transport = items(
        app,
        &[
            Item("play", "Play / Pause", None),
            Item("stop", "Stop", None),
            Item("record", "Record…", None),
            Item("loop", "Loop", None),
            Item("loop-here", "Loop Selection or Section", None),
            Item("go-start", "Go to Start", None),
            Item("go-end", "Go to End", None),
        ],
    )?;

    let cut = PredefinedMenuItem::cut(app, None)?;
    let copy = PredefinedMenuItem::copy(app, None)?;
    let paste = PredefinedMenuItem::paste(app, None)?;
    let select_all = PredefinedMenuItem::select_all(app, None)?;

    let file_menu = if cfg!(target_os = "macos") {
        submenu(app, "File", &[&[add_track, open], &[save, save_as, export], &[close_all]])?
    } else {
        // Without an app menu, Quit lives at the bottom of File.
        submenu(app, "File", &[&[add_track, open], &[save, save_as, export], &[close_all], &[&quit]])?
    };

    let edit_menu = submenu(
        app,
        "Edit",
        &[
            &[&history[0], &history[1]],
            &[&cut, &copy, &paste],
            &[&selection[0], &selection[1], &selection[2], &selection[3]],
            &[&select_all],
        ],
    )?;

    let fullscreen = PredefinedMenuItem::fullscreen(app, None)?;
    let view_menu = submenu(
        app,
        "View",
        &[&[&view[0], &view[1], &view[2]], &[&view[3], &view[4]], &[&fullscreen]],
    )?;

    let transport_menu = submenu(
        app,
        "Transport",
        &[&[&transport[0], &transport[1], &transport[2]], &[&transport[3], &transport[4]]],
    )?;

    let mut menu = MenuBuilder::new(app);
    if cfg!(target_os = "macos") {
        let app_menu = SubmenuBuilder::new(app, &name)
            .about(None)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .item(&quit)
            .build()?;
        let window_menu = SubmenuBuilder::new(app, "Window")
            .minimize()
            .maximize()
            .separator()
            .close_window()
            .build()?;
        menu = menu.items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &transport_menu, &window_menu]);
    } else {
        menu = menu.items(&[&file_menu, &edit_menu, &view_menu, &transport_menu]);
    }
    app.set_menu(menu.build()?)?;

    app.on_menu_event(|app, event| {
        if event.id() == QUIT_ID {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.close();
            }
        } else {
            let _ = app.emit(MENU_EVENT, event.id().0.clone());
        }
    });
    Ok(())
}

/// How one menu item should look right now.
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct MenuItemState {
    pub id: String,
    pub enabled: bool,
    /// A new label, as when Undo names what it would undo.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub text: Option<String>,
}

/// Finds a custom item anywhere in the menu, submenus included.
fn find<R: Runtime>(items: Vec<MenuItemKind<R>>, id: &str) -> Option<MenuItem<R>> {
    for item in items {
        match item {
            MenuItemKind::MenuItem(found) if found.id() == id => return Some(found),
            MenuItemKind::Submenu(sub) => {
                if let Some(found) = find(sub.items().unwrap_or_default(), id) {
                    return Some(found);
                }
            }
            _ => {}
        }
    }
    None
}

/// Enables, disables and relabels menu items as the UI's state changes.
#[tauri::command]
pub fn update_menu(app: AppHandle, items: Vec<MenuItemState>) -> Result<(), String> {
    let Some(menu): Option<Menu<tauri::Wry>> = app.menu() else {
        return Ok(());
    };
    let all = menu.items().map_err(|e| e.to_string())?;
    for state in items {
        if let Some(item) = find(all.clone(), &state.id) {
            item.set_enabled(state.enabled).map_err(|e| e.to_string())?;
            if let Some(text) = state.text {
                item.set_text(text).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}
