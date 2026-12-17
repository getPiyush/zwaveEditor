pub mod analysis;
pub mod decode;
pub mod edit;
pub mod engine;
pub mod encode;
pub mod export;
pub mod fx;
pub mod history;
pub mod loudness;
pub mod master;
pub mod patch;
pub mod pattern;
pub mod peaks;
pub mod progress;
pub mod recording;
pub mod slice;
pub mod stretch;
pub mod synth;
pub mod tone;
pub mod transition;
pub mod voice;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use decode::DecodedAudio;
use history::{Patch, PatchStack};

/// How many edits back a clip can be undone. A step holds only what the edit
/// changed (see `history`), so this can be generous; the session's own undo
/// stack keeps as many.
const MAX_HISTORY: usize = 100;

/// Memory a clip's undo history may use before its oldest steps go. About
/// nine minutes of stereo at 48 kHz, so a cut or a fade costs a sliver of it,
/// and only edits that rewrite a long clip whole use it up quickly.
const MAX_HISTORY_BYTES: usize = 200 * 1024 * 1024;

/// How many times an edit is rerun when the clip changes under it before it
/// gives up. Only a clip being edited from several places at once gets near it.
const MAX_EDIT_ATTEMPTS: usize = 8;

/// One open clip: its current audio, where it came from, and its undo stack.
pub struct ClipEntry {
    pub audio: Arc<DecodedAudio>,
    pub name: String,
    pub path: String,
    pub file_size_bytes: u64,
    /// Bumped on every edit, so the UI knows its cached peaks are stale.
    pub version: u32,
    /// Each step turns the current audio back into what it was before an edit.
    history: PatchStack,
    /// Each step turns the current audio into what an undo took away, most
    /// recent last. A new edit clears it.
    redo: PatchStack,
}

impl ClipEntry {
    pub fn can_undo(&self) -> bool {
        !self.history.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    /// Memory the clip's undo and redo history hold.
    pub fn history_bytes(&self) -> usize {
        self.history.bytes() + self.redo.bytes()
    }
}

/// Audio copied out of a clip, waiting to be pasted. It is a copy, so it
/// survives edits to, or closing of, the clip it came from.
#[derive(Default)]
pub struct Clipboard(pub Mutex<Option<Arc<DecodedAudio>>>);

/// Every clip the session has open, keyed by the id handed to the frontend.
///
/// Decoded audio stays on the Rust side: the UI only ever pulls the peaks it
/// needs to draw, and the mixer shares the very same buffers by `Arc`, so
/// playing a file costs no extra memory.
#[derive(Default)]
pub struct ClipStore {
    clips: Mutex<HashMap<u64, ClipEntry>>,
    next_id: AtomicU64,
}

impl ClipStore {
    pub fn insert(&self, audio: DecodedAudio, name: String, path: String, size: u64) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.clips.lock().unwrap().insert(
            id,
            ClipEntry {
                audio: Arc::new(audio),
                name,
                path,
                file_size_bytes: size,
                version: 0,
                history: PatchStack::default(),
                redo: PatchStack::default(),
            },
        );
        id
    }

    pub fn remove(&self, id: u64) {
        self.clips.lock().unwrap().remove(&id);
    }

    /// Renames a clip. The name is what the track shows and what a project saves.
    pub fn rename<T>(&self, id: u64, name: String, then: impl FnOnce(&ClipEntry) -> T) -> Result<T, String> {
        let mut clips = self.clips.lock().unwrap();
        let entry = clips
            .get_mut(&id)
            .ok_or_else(|| crate::error::clip_not_open(id))?;
        entry.name = name;
        Ok(then(entry))
    }

    pub fn audio(&self, id: u64) -> Option<Arc<DecodedAudio>> {
        self.clips.lock().unwrap().get(&id).map(|e| Arc::clone(&e.audio))
    }

    /// Run `f` against a clip, or fail if it is no longer open.
    pub fn with<T>(&self, id: u64, f: impl FnOnce(&ClipEntry) -> T) -> Result<T, String> {
        let clips = self.clips.lock().unwrap();
        let entry = clips
            .get(&id)
            .ok_or_else(|| crate::error::clip_not_open(id))?;
        Ok(f(entry))
    }

    /// Replaces a clip's audio with the result of `f`, keeping the old version
    /// for undo. The clip is left untouched if `f` fails.
    ///
    /// `f` runs without the store lock held, so a long edit on one clip never
    /// stalls peaks, mixing or imports on the others. If the clip changed while
    /// `f` ran (another edit or an undo landed first), the result is thrown
    /// away and `f` runs again on the new audio, as if the edits had queued.
    pub fn edit<T>(
        &self,
        id: u64,
        f: impl Fn(&DecodedAudio) -> Result<DecodedAudio, String>,
        then: impl FnOnce(&ClipEntry) -> T,
    ) -> Result<T, String> {
        for _ in 0..MAX_EDIT_ATTEMPTS {
            let (audio, version) = self.with(id, |entry| (Arc::clone(&entry.audio), entry.version))?;

            let edited = f(&audio)?;
            // Found outside the lock too: it reads both versions end to end.
            let back = Arc::new(Patch::between(&edited, &audio));

            let mut clips = self.clips.lock().unwrap();
            let entry = clips
                .get_mut(&id)
                .ok_or_else(|| format!("clip {id} was closed during the edit"))?;
            if entry.version != version {
                continue;
            }

            entry.history.push(back, MAX_HISTORY, MAX_HISTORY_BYTES);
            entry.audio = Arc::new(edited);
            entry.version += 1;
            // A new edit starts a new branch; what was undone can't come back.
            entry.redo.clear();

            return Ok(then(entry));
        }
        Err("the track kept changing during the edit; try again".to_string())
    }

    pub fn undo<T>(&self, id: u64, then: impl FnOnce(&ClipEntry) -> T) -> Result<T, String> {
        self.step(id, Direction::Undo, then)
    }

    /// Puts back the version the last undo took away.
    pub fn redo<T>(&self, id: u64, then: impl FnOnce(&ClipEntry) -> T) -> Result<T, String> {
        self.step(id, Direction::Redo, then)
    }

    /// Undo or redo: rebuilds the other version from the top patch, and leaves
    /// a patch on the other stack to come back. Rebuilding copies the clip, so
    /// as with `edit` it happens outside the lock, and is redone if the clip
    /// changed meanwhile.
    fn step<T>(&self, id: u64, direction: Direction, then: impl FnOnce(&ClipEntry) -> T) -> Result<T, String> {
        for _ in 0..MAX_EDIT_ATTEMPTS {
            let (audio, version, patch) = self.with(id, |entry| {
                let stack = match direction {
                    Direction::Undo => &entry.history,
                    Direction::Redo => &entry.redo,
                };
                (Arc::clone(&entry.audio), entry.version, stack.last().cloned())
            })?;
            let patch = patch.ok_or_else(|| match direction {
                Direction::Undo => "there is nothing to undo".to_string(),
                Direction::Redo => "there is nothing to redo".to_string(),
            })?;

            let rebuilt = patch.apply(&audio)?;
            let back = Arc::new(Patch::between(&rebuilt, &audio));

            let mut clips = self.clips.lock().unwrap();
            let entry = clips
                .get_mut(&id)
                .ok_or_else(|| format!("clip {id} was closed meanwhile"))?;
            if entry.version != version {
                continue;
            }
            match direction {
                Direction::Undo => {
                    entry.history.pop();
                    entry.redo.push_untrimmed(back);
                }
                Direction::Redo => {
                    entry.redo.pop();
                    entry.history.push(back, MAX_HISTORY, MAX_HISTORY_BYTES);
                }
            }
            entry.audio = Arc::new(rebuilt);
            entry.version += 1;
            return Ok(then(entry));
        }
        Err("the track kept changing; try again".to_string())
    }
}

#[derive(Clone, Copy)]
enum Direction {
    Undo,
    Redo,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn store_with_clip(frames: usize) -> (ClipStore, u64) {
        let store = ClipStore::default();
        let id = store.insert(edit::silence(frames, 48_000, 1), "a".into(), "a".into(), 0);
        (store, id)
    }

    #[test]
    fn edit_commits_and_keeps_history() {
        let (store, id) = store_with_clip(10);
        let (version, can_undo) = store
            .edit(id, |_| Ok(edit::silence(5, 48_000, 1)), |e| (e.version, e.can_undo()))
            .unwrap();
        assert_eq!((version, can_undo), (1, true));
        assert_eq!(store.audio(id).unwrap().frame_count(), 5);
    }

    #[test]
    fn edit_runs_without_the_store_lock() {
        let (store, id) = store_with_clip(10);
        let other = store.insert(edit::silence(3, 48_000, 1), "b".into(), "b".into(), 0);
        // Reading another clip from inside the edit would deadlock if the lock were held.
        store
            .edit(id, |audio| {
                assert_eq!(store.audio(other).unwrap().frame_count(), 3);
                Ok(edit::silence(audio.frame_count(), 48_000, 1))
            }, |_| ())
            .unwrap();
    }

    #[test]
    fn edit_reruns_when_the_clip_changes_under_it() {
        let (store, id) = store_with_clip(10);
        store.edit(id, |_| Ok(edit::silence(7, 48_000, 1)), |_| ()).unwrap();

        let runs = AtomicUsize::new(0);
        let frames = store
            .edit(
                id,
                |audio| {
                    if runs.fetch_add(1, Ordering::SeqCst) == 0 {
                        // An undo lands while the first run is working.
                        store.undo(id, |_| ()).unwrap();
                    }
                    Ok(edit::silence(audio.frame_count() + 1, 48_000, 1))
                },
                |e| e.audio.frame_count(),
            )
            .unwrap();

        assert_eq!(runs.load(Ordering::SeqCst), 2);
        // The rerun saw the undone 10-frame clip, not the stale 7-frame one.
        assert_eq!(frames, 11);
    }

    #[test]
    fn undo_then_redo_restores_the_edit_and_a_new_edit_clears_redo() {
        let (store, id) = store_with_clip(10);
        store.edit(id, |_| Ok(edit::silence(5, 48_000, 1)), |_| ()).unwrap();
        store.edit(id, |_| Ok(edit::silence(3, 48_000, 1)), |_| ()).unwrap();

        store.undo(id, |_| ()).unwrap();
        store.undo(id, |_| ()).unwrap();
        assert_eq!(store.audio(id).unwrap().frame_count(), 10);
        assert!(store.with(id, |e| e.can_redo()).unwrap());

        store.redo(id, |_| ()).unwrap();
        assert_eq!(store.audio(id).unwrap().frame_count(), 5);
        store.redo(id, |_| ()).unwrap();
        assert_eq!(store.audio(id).unwrap().frame_count(), 3);
        assert!(store.redo(id, |_| ()).is_err(), "nothing left to redo");

        store.undo(id, |_| ()).unwrap();
        store.edit(id, |_| Ok(edit::silence(7, 48_000, 1)), |_| ()).unwrap();
        assert!(!store.with(id, |e| e.can_redo()).unwrap(), "an edit drops the undone branch");
        store.undo(id, |_| ()).unwrap();
        assert_eq!(store.audio(id).unwrap().frame_count(), 5);
    }

    #[test]
    fn real_edits_undo_exactly_and_cost_only_what_changed() {
        let rate = 48_000;
        let frames = rate as usize * 120; // two minutes
        let tone = |offset: f32| (0..frames).map(|i| ((i as f32 * 0.01) + offset).sin()).collect::<Vec<_>>();
        let original = DecodedAudio {
            channels: vec![tone(0.0), tone(1.0)],
            sample_rate: rate,
            codec: "test".into(),
            bits_per_sample: None,
        };
        let store = ClipStore::default();
        let id = store.insert(original, "a".into(), "a".into(), 0);
        let snapshot = || store.audio(id).unwrap().channels.clone();
        let start = snapshot();

        let second = rate as usize;
        store.edit(id, |a| edit::delete_range(a, 60 * second, 62 * second), |_| ()).unwrap();
        store.edit(id, |a| edit::fade_in(a, 0, second), |_| ()).unwrap();
        store.edit(id, |a| edit::adjust_volume(a, 90 * second, 93 * second, 0.5), |_| ()).unwrap();
        let end = snapshot();

        // Two seconds cut, one faded, three turned down: six seconds of stereo,
        // where whole copies would have held six minutes.
        let bytes = store.with(id, |e| e.history_bytes()).unwrap();
        assert!(bytes <= 6 * second * 2 * 4 + 64, "history holds {bytes} bytes");

        for _ in 0..3 {
            store.undo(id, |_| ()).unwrap();
        }
        assert!(snapshot() == start, "undo gives back the original, bit for bit");
        for _ in 0..3 {
            store.redo(id, |_| ()).unwrap();
        }
        assert!(snapshot() == end, "redo gives back every edit");
    }

    #[test]
    fn edit_fails_when_the_clip_is_closed_meanwhile() {
        let (store, id) = store_with_clip(10);
        let result = store.edit(id, |audio| {
            store.remove(id);
            Ok(edit::silence(audio.frame_count(), 48_000, 1))
        }, |_| ());
        assert!(result.is_err());
    }
}
