# Code review findings: work list

Taken from a review of the Rust backend, the state layer and the main UI
components. Items are ticked off as they land. The order at the bottom is the
order to work in.

## Architecture

- [x] **A1. Heavy commands block the main thread (high).** No command in
  `src-tauri/src/commands.rs` is `async`, and Tauri 2 runs non-async commands on
  the main thread. Decode, enhance, export, render, analyze and save freeze the
  window.
  - Make them `async` and do the work in `tauri::async_runtime::spawn_blocking`.
  - Done: every slow command goes through `off_main` (`spawn_blocking`).
  - Progress events and cancellation: done under U3.
- [x] **A2. One lock covers every clip during an edit (high).** `ClipStore::edit`
  holds the store-wide mutex while it runs the DSP.
  - Clone the `Arc<DecodedAudio>` and `version` under the lock, run the DSP
    unlocked, then commit only if `version` hasn't changed.
- [x] **A3. The session screen re-renders 60×/s during playback (high).**
  - `useTransport` calls `setPosition` every frame at the top of `SessionScreen`.
  - No `React.memo` anywhere.
  - The keydown effect depends on `position`, so the listener is re-added every
    frame.
  - Fix: keep the playhead in a ref or small store that only the playhead and
    time readout read; read `positionRef` in the key handler; memoize
    `TrackHeader`, `TrackWaveform`, `Timeline`; later, push transport state
    from Rust over a Tauri `Channel`.
  - Done: playhead store (`src/lib/playhead.ts`); only `PlayheadText`,
    `PlayheadLine` and the paste readout subscribe; follow-playhead subscribes
    without re-rendering; transport `state` only changes when the engine
    reports something new; `TrackWaveform` is memoized.
  - Still open: memoizing `TrackHeader` and `Timeline` first needs their
    callback props made stable (they get inline closures today); pushing
    transport state from Rust over a `Channel`.
- [ ] **A4. Two components hold most of the app.** `App.tsx` (927 lines) and
  `SessionScreen.tsx` (1,229 lines, 59 hooks, ~40 props).
  - Move session state into a store split by area: session, selection and
    clipboard, view, transport, beat, dialogs.
  - Pull shortcuts into a `useShortcuts` hook driven by one command table.
  - Step 1 done: Zustand stores in `src/state/` (session, beat, editing, view,
    transport, dialogs, plus project actions); `SHORTCUTS` table in
    `src/state/shortcuts.ts`; `SessionScreen` is layout only, split into
    `src/components/session/`; `App` mounts `AppServices`, the screen and the
    beat overlays. Child components keep their props for now.
- [x] **A5. Undo is per clip and covers only audio edits.**
  - 12 full copies per clip (a 10-minute stereo clip can reach ~2.7 GB).
  - Gain, offset, mute, order, effects, stems and track removal can't be undone.
  - ⌘Z undoes only the last-edited track; no redo.
  - Fix: session-wide command stack in the frontend (audio edits as clip-version
    references, plus mix changes), redo, and range-only or on-disk history in Rust.
  - Step 2 done: `src/state/history.ts`. One undo/redo stack for the session
    (audio edits, renames, every track, pattern and stem change); slider drags
    merge; inside a stem undo is the stem's, and leaving folds it into one
    "Edit stem" step. Rust clips gained redo. Clips close only once neither
    the session nor the history refers to them. The per-track undo button is
    gone in favour of header and menu Undo/Redo. Tests: `history.test.ts`.
  - Step 3 done: `src-tauri/src/audio/history.rs`. Each Rust undo step keeps
    only what the edit changed, found by comparing versions from both ends, so
    every edit benefits. Up to 100 steps per clip within 200 MB; undo and redo
    rebuild outside the store lock.
- [x] **A6. The Rust/TypeScript boundary is copied by hand.**
  - Generate bindings with tauri-specta or ts-rs.
  - Typed error enum (`thiserror` + `Serialize`) instead of `String`.
  - Split `commands.rs` into `commands/{clips,edit,transport,project,beat,recording}.rs`.
  - Done: ts-rs generates `src/bindings` (`npm run bindings`), which
    `types.ts` re-exports; `api.ts` builds requests against them. Commands
    fail with `CommandError { kind, message }` (`src-tauri/src/error.rs`, no
    thiserror needed), raised in the UI as a `CommandError` (`src/lib/errors.ts`).
    `commands/` has clips, editing, transport, exports, recordings, project, beat.
    The `invoke` wrappers themselves are still hand-written.
- [ ] **A7. Smaller items**
  - [ ] Settings live in both `localStorage` and Rust's `settings.json`; move them all to Rust.
  - [ ] CSP is off (`"csp": null`); set a strict one.
  - [ ] No frontend tests or CI: Vitest for `beat.ts`, `beatGen.ts`, `stem.ts`,
    `waveform.ts`; a GitHub Action running `cargo test` and `tsc`.
    (Vitest is set up, `npm test`; the four helpers are covered, plus the
    stores' history, jobs, toasts and commands. CI was skipped by choice.)
  - [ ] Playback drops channels beyond stereo and resamples linearly; use
    `rubato` for export.

## User experience

- [ ] **U1. Save and recovery (most important)**
  - [x] Autosave to a recovery folder every N seconds; offer restore on launch.
    Every 15 s while there is unsaved work, to `<workspace>/.recovery/session`;
    unchanged audio is not rewritten. Paused inside a stem.
  - [x] Shortcuts: ⌘S, ⌘⇧S, ⌘O, ⌘E, ⌘A, ⌘⇧Z (and Ctrl+Y off the Mac).
  - [ ] Recent projects on the empty screen.
- [x] **U2. Native menu bar** (File, Edit, View, Transport with shortcuts); keep
  the hamburger for mobile. (`src-tauri/src/menu.rs`, `src/state/nativeMenu.ts`;
  menu and shortcuts share `src/state/commands.ts`. The hamburger stays on
  desktop too for now.)
- [x] **U3. Progress and cancel** for import, export, voice enhancement, stem
  mixdown and beat generation (needs A1). (`src-tauri/src/audio/progress.rs`,
  `src/state/jobs.ts`; also open and save. Vocal analysis is not covered yet.)
- [ ] **U4. Less clutter around editing**
  - [ ] Edit bar: keep Copy, Cut, Paste, Delete, Crop as icons; move Repeat,
    Adjust and effects into a right-click menu.
  - [x] Dismissable toasts instead of `session__error`; "Track removed · Undo"
    instead of confirm dialogs. (`src/state/toasts.ts`, `Toaster.tsx`. Delete
    track and Close all no longer ask; Close all is now an undoable step.)
  - [ ] Show the empty edit-bar hint only until the first selection.
- [ ] **U5. Make hidden gestures visible**
  - [ ] Cursor changes while a modifier is held, hover hint, "?" shortcut sheet.
  - [ ] A visible drag handle for moving a track along the timeline.
- [ ] **U6. Editing basics**
  - [ ] Play selection and loop toggle (engine has `play_until`).
  - [ ] Markers or regions; snap to zero crossing in Editor mode.
  - [ ] Clip gain and fade handles on the waveform.
  - [ ] Input meter while recording; output meters per track and on the master.
- [ ] **U7. Beat mode and stems**
  - [ ] Make Beat a property of each project rather than a global switch.
  - [ ] Make the inside of a stem visibly distinct (tinted background).
- [ ] **U8. Accessibility and polish**
  - [ ] Trap focus in dialogs (native `<dialog>`).
  - [ ] Check dark-theme contrast.
  - [ ] Respect `prefers-reduced-motion`.
  - [ ] Remember each project's zoom and scroll position.

## Order

1. A1 + A2: async commands and the narrower clip lock.
2. A3: stop the per-frame re-renders.
3. U1: autosave, ⌘S, ⌘⇧Z.
4. A4 + A5: store refactor, session-wide undo and redo.
5. U2, U4 (toasts), U3: native menu, toasts, progress.
6. A6, A7: generated bindings, CI, tests.
