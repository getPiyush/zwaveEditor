//! The error every command fails with: what kind of failure it is, so the UI
//! can respond to it (a cancel isn't reported, a missing file can be named),
//! and a message to show.
//!
//! Below the commands, the audio and workspace code fails with plain strings.
//! They become a `CommandError` at the command boundary (`From<String>`),
//! which recognises the few kinds that matter by the shared constructors here
//! that made them. Anything else is `Failed`.

use std::fmt;
use std::path::Path;

use serde::Serialize;

use crate::audio::progress::is_cancelled;

/// What went wrong, broadly enough for the UI to act on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub enum ErrorKind {
    /// The user cancelled the job. Not a failure to report.
    Cancelled,
    /// A file it needed isn't there (moved, renamed, or on another machine).
    FileMissing,
    /// The clip was closed, as when its track was removed meanwhile.
    ClipNotOpen,
    /// The audio device: none there, in use, or refused.
    Device,
    /// Anything else.
    Failed,
}

/// A command's failure, as the UI receives it: `{ kind, message }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct CommandError {
    pub kind: ErrorKind,
    pub message: String,
}

impl CommandError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        CommandError { kind, message: message.into() }
    }

    /// A failure of the audio device, whatever it said.
    pub fn device(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Device, message)
    }
}

impl fmt::Display for CommandError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CommandError {}

impl From<String> for CommandError {
    fn from(message: String) -> Self {
        let kind = if is_cancelled(&message) {
            ErrorKind::Cancelled
        } else if message.contains(FILE_MISSING) {
            ErrorKind::FileMissing
        } else if is_clip_not_open(&message) {
            ErrorKind::ClipNotOpen
        } else {
            ErrorKind::Failed
        };
        CommandError { kind, message }
    }
}

impl From<&str> for CommandError {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

const FILE_MISSING: &str = "file not found: ";

/// The message for a file that isn't there. Recognised as `FileMissing`, even
/// with more said around it ("Vocals: file not found: …").
pub fn file_missing(path: &Path) -> String {
    format!("{FILE_MISSING}{}", path.display())
}

/// The message for a clip that isn't open (any more). Recognised as `ClipNotOpen`.
pub fn clip_not_open(id: u64) -> String {
    format!("clip {id} is not open")
}

fn is_clip_not_open(message: &str) -> bool {
    message.starts_with("clip ") && (message.ends_with(" is not open") || message.contains(" was closed"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(message: String) -> ErrorKind {
        CommandError::from(message).kind
    }

    #[test]
    fn recognises_the_kinds_the_ui_acts_on() {
        assert_eq!(kind("cancelled".into()), ErrorKind::Cancelled);
        assert_eq!(kind(file_missing(Path::new("/a/b.wav"))), ErrorKind::FileMissing);
        assert_eq!(kind(format!("Vocals: {}", file_missing(Path::new("x.wav")))), ErrorKind::FileMissing);
        assert_eq!(kind(clip_not_open(7)), ErrorKind::ClipNotOpen);
        assert_eq!(kind("clip 7 was closed during the edit".into()), ErrorKind::ClipNotOpen);
        assert_eq!(kind("unsupported or corrupt audio file".into()), ErrorKind::Failed);
    }

    #[test]
    fn keeps_the_message_and_serializes_for_the_ui() {
        let error = CommandError::from(clip_not_open(3));
        assert_eq!(error.to_string(), "clip 3 is not open");
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({ "kind": "clipNotOpen", "message": "clip 3 is not open" }),
        );
    }
}
