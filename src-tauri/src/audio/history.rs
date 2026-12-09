//! Undo history for a clip, kept as differences rather than whole copies.
//!
//! An edit nearly always changes one stretch of a clip and leaves the audio
//! either side of it alone, if shifted. So instead of keeping the previous
//! version whole, a step keeps only what differs: how many frames at the start
//! and at the end the two versions share, and the samples in between. A cut of
//! a few seconds from a ten-minute clip costs those few seconds, not ten
//! minutes. The difference is found by comparing the two versions from each
//! end, so every edit gets this for free, whatever it does.

use std::collections::VecDeque;
use std::sync::Arc;

use super::decode::DecodedAudio;

/// Turns one version of a clip (`from`) into another (`to`): keep `prefix`
/// frames from the start of `from` and `suffix` from its end, with `middle`
/// between them. Only valid against the exact version it was made from.
#[derive(Debug)]
pub struct Patch {
    prefix: usize,
    suffix: usize,
    /// `to`'s samples between the shared ends, one buffer per channel. When the
    /// channel count or sample rate changed, this is the whole of `to`.
    middle: Vec<Vec<f32>>,
    sample_rate: u32,
    codec: String,
    bits_per_sample: Option<u32>,
}

impl Patch {
    /// What turns `from` into `to`.
    pub fn between(from: &DecodedAudio, to: &DecodedAudio) -> Patch {
        let same_layout =
            from.channel_count() == to.channel_count() && from.sample_rate == to.sample_rate;
        let (prefix, suffix) = if same_layout { shared_ends(from, to) } else { (0, 0) };
        let end = to.frame_count() - suffix;
        Patch {
            prefix,
            suffix: if same_layout { suffix } else { 0 },
            middle: to.channels.iter().map(|ch| ch[prefix..end].to_vec()).collect(),
            sample_rate: to.sample_rate,
            codec: to.codec.clone(),
            bits_per_sample: to.bits_per_sample,
        }
    }

    /// Rebuilds the version this patch leads to from the one it was made from.
    pub fn apply(&self, from: &DecodedAudio) -> Result<DecodedAudio, String> {
        let whole = self.prefix == 0 && self.suffix == 0;
        let fits = whole
            || (from.channel_count() == self.middle.len()
                && from.frame_count() >= self.prefix + self.suffix);
        if !fits {
            return Err("the undo history no longer matches this track".to_string());
        }
        let channels = if whole {
            self.middle.clone()
        } else {
            from.channels
                .iter()
                .zip(&self.middle)
                .map(|(source, middle)| {
                    let mut out = Vec::with_capacity(self.prefix + middle.len() + self.suffix);
                    out.extend_from_slice(&source[..self.prefix]);
                    out.extend_from_slice(middle);
                    out.extend_from_slice(&source[source.len() - self.suffix..]);
                    out
                })
                .collect()
        };
        Ok(DecodedAudio {
            channels,
            sample_rate: self.sample_rate,
            codec: self.codec.clone(),
            bits_per_sample: self.bits_per_sample,
        })
    }

    /// Memory the patch holds.
    pub fn bytes(&self) -> usize {
        self.middle.iter().map(|ch| ch.len() * std::mem::size_of::<f32>()).sum()
    }
}

/// How many frames `a` and `b` share at their start, and then at their end.
/// Compared bit for bit, so a sample only counts as unchanged if it is.
fn shared_ends(a: &DecodedAudio, b: &DecodedAudio) -> (usize, usize) {
    let limit = a.frame_count().min(b.frame_count());
    let same = |x: &f32, y: &f32| x.to_bits() == y.to_bits();

    let prefix = a
        .channels
        .iter()
        .zip(&b.channels)
        .map(|(x, y)| x[..limit].iter().zip(&y[..limit]).position(|(p, q)| !same(p, q)).unwrap_or(limit))
        .min()
        .unwrap_or(0);

    // The shared end can't reach back into the shared start.
    let room = limit - prefix;
    let suffix = a
        .channels
        .iter()
        .zip(&b.channels)
        .map(|(x, y)| {
            x.iter()
                .rev()
                .zip(y.iter().rev())
                .take(room)
                .position(|(p, q)| !same(p, q))
                .unwrap_or(room)
        })
        .min()
        .unwrap_or(0);

    (prefix, suffix)
}

/// A stack of patches, oldest first, kept within a number of steps and a
/// memory budget by dropping the oldest. The newest step is always kept, so
/// the last edit can be undone however large it was.
#[derive(Default)]
pub struct PatchStack {
    steps: VecDeque<Arc<Patch>>,
    bytes: usize,
}

impl PatchStack {
    pub fn push(&mut self, patch: Arc<Patch>, max_steps: usize, max_bytes: usize) {
        self.bytes += patch.bytes();
        self.steps.push_back(patch);
        while self.steps.len() > 1 && (self.steps.len() > max_steps || self.bytes > max_bytes) {
            if let Some(dropped) = self.steps.pop_front() {
                self.bytes -= dropped.bytes();
            }
        }
    }

    /// Pushes without trimming. For redo, which only ever holds what undo took off.
    pub fn push_untrimmed(&mut self, patch: Arc<Patch>) {
        self.bytes += patch.bytes();
        self.steps.push_back(patch);
    }

    pub fn pop(&mut self) -> Option<Arc<Patch>> {
        let patch = self.steps.pop_back()?;
        self.bytes -= patch.bytes();
        Some(patch)
    }

    pub fn last(&self) -> Option<&Arc<Patch>> {
        self.steps.back()
    }

    pub fn clear(&mut self) {
        self.steps.clear();
        self.bytes = 0;
    }

    pub fn is_empty(&self) -> bool {
        self.steps.is_empty()
    }

    pub fn len(&self) -> usize {
        self.steps.len()
    }

    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn audio(channels: Vec<Vec<f32>>, rate: u32) -> DecodedAudio {
        DecodedAudio { channels, sample_rate: rate, codec: "test".into(), bits_per_sample: None }
    }

    fn ramp(frames: usize, offset: f32) -> Vec<f32> {
        (0..frames).map(|i| i as f32 * 0.001 + offset).collect()
    }

    fn stereo(frames: usize) -> DecodedAudio {
        audio(vec![ramp(frames, 0.0), ramp(frames, 0.5)], 48_000)
    }

    /// Checks both directions round-trip exactly, and returns the forward patch.
    fn round_trip(from: &DecodedAudio, to: &DecodedAudio) -> Patch {
        let forward = Patch::between(from, to);
        let back = Patch::between(to, from);
        assert_eq!(forward.apply(from).unwrap().channels, to.channels);
        assert_eq!(back.apply(to).unwrap().channels, from.channels);
        forward
    }

    #[test]
    fn a_cut_keeps_only_what_was_cut() {
        let from = stereo(10_000);
        let mut to = stereo(10_000);
        for ch in &mut to.channels {
            ch.drain(4_000..4_100);
        }
        let back = Patch::between(&to, &from);
        assert_eq!(back.bytes(), 100 * 2 * 4, "two channels of the 100 frames removed");
        round_trip(&from, &to);
    }

    #[test]
    fn a_change_in_place_keeps_only_the_changed_stretch() {
        let from = stereo(10_000);
        let mut to = stereo(10_000);
        for ch in &mut to.channels {
            for s in &mut ch[2_000..2_500] {
                *s *= 0.5;
            }
        }
        let back = Patch::between(&to, &from);
        assert_eq!(back.bytes(), 500 * 2 * 4);
        round_trip(&from, &to);
    }

    #[test]
    fn inserts_at_either_end_and_in_the_middle_round_trip() {
        let from = stereo(1_000);
        let extra = ramp(300, 9.0);
        for at in [0, 500, 1_000] {
            let mut to = stereo(1_000);
            for ch in &mut to.channels {
                ch.splice(at..at, extra.iter().copied());
            }
            round_trip(&from, &to);
        }
    }

    #[test]
    fn repeated_audio_does_not_confuse_the_shared_ends() {
        // A stretch of silence pasted into silence: the ends overlap whichever
        // way they're matched, and the patch must still rebuild exactly.
        let from = audio(vec![vec![0.0; 1_000]], 48_000);
        let to = audio(vec![vec![0.0; 1_400]], 48_000);
        let patch = round_trip(&from, &to);
        assert!(patch.bytes() <= 400 * 4);
    }

    #[test]
    fn a_new_channel_count_or_rate_keeps_the_whole_version() {
        let from = stereo(500);
        let mono = audio(vec![ramp(500, 0.0)], 48_000);
        round_trip(&from, &mono);
        let resampled = audio(vec![ramp(500, 0.0), ramp(500, 0.5)], 44_100);
        let patch = round_trip(&from, &resampled);
        assert_eq!(patch.apply(&from).unwrap().sample_rate, 44_100);
    }

    #[test]
    fn an_empty_clip_round_trips() {
        round_trip(&stereo(0), &stereo(200));
        round_trip(&stereo(200), &stereo(0));
    }

    #[test]
    fn applying_to_the_wrong_version_fails_rather_than_corrupting() {
        let from = stereo(1_000);
        let to = stereo(800);
        let patch = Patch::between(&from, &to);
        assert!(patch.apply(&stereo(10)).is_err());
    }

    #[test]
    fn the_stack_drops_oldest_steps_past_its_budget_but_keeps_the_newest() {
        let small = |n: usize| Arc::new(Patch::between(&stereo(0), &stereo(n)));
        let mut stack = PatchStack::default();
        for _ in 0..5 {
            stack.push(small(100), 3, usize::MAX);
        }
        assert_eq!(stack.len(), 3, "step limit");

        let mut stack = PatchStack::default();
        stack.push(small(100), 100, 2_000); // 800 bytes
        stack.push(small(100), 100, 2_000); // 1600
        stack.push(small(100), 100, 2_000); // 2400: oldest goes
        assert_eq!((stack.len(), stack.bytes()), (2, 1_600));

        stack.push(small(10_000), 100, 2_000); // alone over budget: kept anyway
        assert_eq!(stack.len(), 1);
    }
}
