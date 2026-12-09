//! How far a long job has got, and a way to stop it.
//!
//! Slow work (decoding, mixing, encoding, voice enhancement, rendering a
//! pattern) takes a `Progress` and calls `set` as it goes. That reports the
//! fraction done, and returns `Err(CANCELLED)` once the job has been
//! cancelled, which the work passes straight up with `?`, so a cancelled job
//! stops at the next check and changes nothing.
//!
//! A job made of stages hands each stage a `part` of its range, so the stage
//! can count from 0 to 1 without knowing where it sits in the whole.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The error a cancelled job ends with. The UI tells it apart from failures.
pub const CANCELLED: &str = "cancelled";

/// Whether an error is a cancellation rather than a failure.
pub fn is_cancelled(error: &str) -> bool {
    error == CANCELLED
}

/// Reports are sent at most this often, and on a step of at least `MIN_STEP`.
const MIN_INTERVAL: Duration = Duration::from_millis(80);
const MIN_STEP: f32 = 0.01;

struct Shared {
    cancelled: Arc<AtomicBool>,
    report: Box<dyn Fn(f32) + Send + Sync>,
    /// The last fraction reported, and when.
    last: Mutex<(f32, Instant)>,
}

/// A job's progress, or a stage of it. Cheap to clone.
#[derive(Clone)]
pub struct Progress {
    shared: Option<Arc<Shared>>,
    /// The stretch of the whole job this stage covers.
    from: f32,
    span: f32,
}

impl Progress {
    /// Reports nowhere and is never cancelled: for work nobody is watching.
    pub fn none() -> Self {
        Progress { shared: None, from: 0.0, span: 1.0 }
    }

    /// A job reporting its fraction done to `report`, stopped when `cancelled` is set.
    pub fn new(cancelled: Arc<AtomicBool>, report: impl Fn(f32) + Send + Sync + 'static) -> Self {
        Progress {
            shared: Some(Arc::new(Shared {
                cancelled,
                report: Box::new(report),
                last: Mutex::new((-1.0, Instant::now() - MIN_INTERVAL)),
            })),
            from: 0.0,
            span: 1.0,
        }
    }

    /// The stage of this job from `start` to `end` of it (fractions of this stage).
    pub fn part(&self, start: f32, end: f32) -> Progress {
        let (start, end) = (start.clamp(0.0, 1.0), end.clamp(0.0, 1.0));
        Progress { shared: self.shared.clone(), from: self.from + self.span * start, span: self.span * (end - start).max(0.0) }
    }

    /// The `index`th of `count` equal stages.
    pub fn share(&self, index: usize, count: usize) -> Progress {
        let count = count.max(1) as f32;
        self.part(index as f32 / count, (index + 1) as f32 / count)
    }

    /// Records that this stage is `fraction` done. Fails with `CANCELLED` once
    /// the job has been cancelled.
    pub fn set(&self, fraction: f32) -> Result<(), String> {
        let Some(shared) = &self.shared else { return Ok(()) };
        if shared.cancelled.load(Ordering::Relaxed) {
            return Err(CANCELLED.to_string());
        }
        let overall = self.from + self.span * fraction.clamp(0.0, 1.0);
        let mut last = shared.last.lock().unwrap();
        let now = Instant::now();
        if (overall - last.0).abs() >= MIN_STEP && now.duration_since(last.1) >= MIN_INTERVAL {
            *last = (overall, now);
            drop(last);
            (shared.report)(overall);
        }
        Ok(())
    }

    /// Fails with `CANCELLED` once the job has been cancelled; reports nothing.
    pub fn check(&self) -> Result<(), String> {
        match &self.shared {
            Some(shared) if shared.cancelled.load(Ordering::Relaxed) => Err(CANCELLED.to_string()),
            _ => Ok(()),
        }
    }

    /// For a loop over `total` items: reports and checks every so often rather
    /// than on every item, which in a per-sample loop would cost more than the work.
    pub fn tick(&self, done: usize, total: usize) -> Result<(), String> {
        if done % TICK_EVERY == 0 && total > 0 {
            self.set(done as f32 / total as f32)
        } else {
            Ok(())
        }
    }
}

/// How many items a `tick`ed loop runs between checks: well under a tenth of a
/// second of audio at any sample rate, and cheap next to the work between.
pub const TICK_EVERY: usize = 1 << 14;

#[cfg(test)]
mod tests {
    use super::*;

    fn recorder() -> (Progress, Arc<AtomicBool>, Arc<Mutex<Vec<f32>>>) {
        let cancelled = Arc::new(AtomicBool::new(false));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&seen);
        let progress = Progress::new(Arc::clone(&cancelled), move |f| sink.lock().unwrap().push(f));
        (progress, cancelled, seen)
    }

    #[test]
    fn stages_report_their_share_of_the_whole() {
        let (progress, _, seen) = recorder();
        progress.share(1, 2).set(0.5).unwrap(); // halfway through the second half
        assert_eq!(*seen.lock().unwrap(), vec![0.75]);
    }

    #[test]
    fn reports_are_throttled() {
        let (progress, _, seen) = recorder();
        for i in 0..1000 {
            progress.set(i as f32 / 1000.0).unwrap();
        }
        assert!(seen.lock().unwrap().len() < 5, "a burst of updates sends only a few");
    }

    #[test]
    fn cancelling_stops_the_next_check() {
        let (progress, cancelled, _) = recorder();
        assert!(progress.part(0.2, 0.4).check().is_ok());
        cancelled.store(true, Ordering::Relaxed);
        assert_eq!(progress.part(0.2, 0.4).set(0.1), Err(CANCELLED.to_string()));
        assert!(progress.check().is_err());
    }

    #[test]
    fn nobody_watching_never_cancels() {
        assert!(Progress::none().set(0.5).is_ok());
        assert!(Progress::none().check().is_ok());
    }
}
