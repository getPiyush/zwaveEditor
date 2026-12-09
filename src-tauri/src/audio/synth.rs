//! Built-in drum and instrument voices, synthesised rather than sampled, so a beat
//! can be made with no sound files at all and nothing needs licensing.
//!
//! Every voice renders one mono hit at a given rate and is normalised to the
//! same peak, so a pattern's row volumes mean the same thing for each.

use std::f32::consts::TAU;

use serde::Deserialize;

/// Peak level each rendered hit is normalised to.
const HIT_PEAK: f32 = 0.9;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "SynthVoice"))]
#[serde(rename_all = "camelCase")]
pub enum Voice {
    Kick,
    /// A tuned, long sine bass: the 808.
    Bass808,
    Snare,
    Clap,
    ClosedHat,
    OpenHat,
    /// An FM bell, tuned.
    Chime,
    /// A rim click: short, woody, cuts through a busy mix.
    Rim,
    /// A tuned floor-to-rack tom.
    Tom,
    Shaker,
    Cowbell,
    // Melodic instruments, all tuned.
    Piano,
    ElectricPiano,
    Guitar,
    Bass,
    Organ,
    Strings,
    Brass,
    Flute,
    Marimba,
    SynthLead,
    // Orchestra, all tuned.
    Violin,
    Viola,
    Cello,
    Contrabass,
    /// Plucked section strings.
    Pizzicato,
    Harp,
    Oboe,
    Clarinet,
    Bassoon,
    Trumpet,
    FrenchHorn,
    Trombone,
    Tuba,
    Timpani,
    Glockenspiel,
    Xylophone,
    Celesta,
    // Indian classical.
    /// Plucked, with the buzzing jawari bridge and sympathetic strings.
    Sitar,
    Sarod,
    Veena,
    /// The drone that accompanies a raga.
    Tanpura,
    Sarangi,
    Santoor,
    Bansuri,
    Shehnai,
    Harmonium,
    /// The tabla's right-hand, tuned drum (dayan).
    Tabla,
    /// The tabla's left-hand bass drum, with its pitch glide.
    Bayan,
    Mridangam,
    // Indian folk.
    /// The dhol's bass head (dagga).
    Dhol,
    /// The dhol's treble head, played with a thin stick (tilli).
    DholTilli,
    Dholak,
    Ghatam,
    Kanjira,
    Manjira,
    Ektara,
    Tumbi,
    Nadaswaram,
    Pungi,
    /// The conch.
    Shankh,
}

impl Voice {
    /// Whether the voice uses the row's note.
    pub fn is_tuned(self) -> bool {
        !matches!(
            self,
            Voice::Kick
                | Voice::Snare
                | Voice::Clap
                | Voice::ClosedHat
                | Voice::OpenHat
                | Voice::Rim
                | Voice::Shaker
                | Voice::Cowbell
                | Voice::Dhol
                | Voice::DholTilli
                | Voice::Dholak
                | Voice::Ghatam
                | Voice::Kanjira
                | Voice::Manjira
        )
    }
}

/// Converts a MIDI note number to Hz (A4 = 69 = 440 Hz).
pub fn note_to_hz(note: f32) -> f32 {
    440.0 * 2f32.powf((note - 69.0) / 12.0)
}

/// Renders one hit of `voice`. `note` is a MIDI note number and only matters
/// for tuned voices.
pub fn render(voice: Voice, note: f32, rate: u32) -> Vec<f32> {
    let rate = rate.max(8_000) as f32;
    let mut out = match voice {
        Voice::Kick => kick(rate),
        Voice::Bass808 => bass_808(note_to_hz(note), rate),
        Voice::Snare => snare(rate),
        Voice::Clap => clap(rate),
        Voice::ClosedHat => hat(rate, 0.09, 45.0),
        Voice::OpenHat => hat(rate, 0.5, 7.0),
        Voice::Chime => chime(note_to_hz(note), rate),
        Voice::Rim => rim(rate),
        Voice::Tom => tom(note_to_hz(note), rate),
        Voice::Shaker => shaker(rate),
        Voice::Cowbell => cowbell(rate),
        Voice::Piano => piano(note_to_hz(note), rate),
        Voice::ElectricPiano => electric_piano(note_to_hz(note), rate),
        Voice::Guitar => pluck(note_to_hz(note), rate, 0.55, 2.0, 0x6b17),
        Voice::Bass => pluck(note_to_hz(note), rate, 0.2, 1.4, 0xba55),
        Voice::Organ => organ(note_to_hz(note), rate),
        Voice::Strings => strings(note_to_hz(note), rate),
        Voice::Brass => brass(note_to_hz(note), rate),
        Voice::Flute => flute(note_to_hz(note), rate),
        Voice::Marimba => marimba(note_to_hz(note), rate),
        Voice::SynthLead => synth_lead(note_to_hz(note), rate),
        Voice::Violin => bowed(note_to_hz(note), rate, Bow { bright: 7.0, body: 2_800.0, vibrato: 0.006, seconds: 1.6, seed: 0x7101 }),
        Voice::Viola => bowed(note_to_hz(note), rate, Bow { bright: 5.5, body: 1_900.0, vibrato: 0.005, seconds: 1.7, seed: 0x7102 }),
        Voice::Cello => bowed(note_to_hz(note), rate, Bow { bright: 5.0, body: 1_100.0, vibrato: 0.005, seconds: 1.9, seed: 0xce11 }),
        Voice::Contrabass => bowed(note_to_hz(note), rate, Bow { bright: 4.0, body: 600.0, vibrato: 0.003, seconds: 1.9, seed: 0xcb55 }),
        Voice::Pizzicato => pluck(note_to_hz(note), rate, 0.3, 0.7, 0x9122),
        Voice::Harp => harp(note_to_hz(note), rate),
        // Reeds: the harmonic recipe is what tells them apart.
        Voice::Oboe => reed(note_to_hz(note), rate, Reed { formant: 1_400.0, odd_only: false, breath: 0.06, seconds: 1.3, vibrato: 0.004, vibrato_hz: 5.0, seed: 0x0b0e }),
        Voice::Clarinet => reed(note_to_hz(note), rate, Reed { formant: 2_200.0, odd_only: true, breath: 0.04, seconds: 1.3, vibrato: 0.004, vibrato_hz: 5.0, seed: 0xc1a1 }),
        Voice::Bassoon => reed(note_to_hz(note), rate, Reed { formant: 500.0, odd_only: false, breath: 0.05, seconds: 1.4, vibrato: 0.004, vibrato_hz: 5.0, seed: 0xba55 }),
        Voice::Trumpet => horn(note_to_hz(note), rate, Horn { open: 8.0, rest: 3.5, attack: 0.02, seconds: 1.0 }),
        Voice::FrenchHorn => horn(note_to_hz(note), rate, Horn { open: 2.5, rest: 1.6, attack: 0.06, seconds: 1.4 }),
        Voice::Trombone => horn(note_to_hz(note), rate, Horn { open: 6.0, rest: 2.5, attack: 0.035, seconds: 1.2 }),
        Voice::Tuba => horn(note_to_hz(note), rate, Horn { open: 3.0, rest: 1.8, attack: 0.05, seconds: 1.3 }),
        Voice::Timpani => timpani(note_to_hz(note), rate),
        Voice::Glockenspiel => glockenspiel(note_to_hz(note), rate),
        Voice::Xylophone => xylophone(note_to_hz(note), rate),
        Voice::Celesta => celesta(note_to_hz(note), rate),
        // Indian strings: the jawari recipe is what tells them apart.
        Voice::Sitar => jawari(note_to_hz(note), rate, Jawari { brightness: 0.6, seconds: 2.6, buzz: 0.6, bloom: 0.02, jiva: 2_800.0, body: 900.0, sympathetic: 0.35, seed: 0x5174 }),
        Voice::Sarod => jawari(note_to_hz(note), rate, Jawari { brightness: 0.75, seconds: 1.8, buzz: 0.15, bloom: 0.01, jiva: 3_500.0, body: 1_100.0, sympathetic: 0.2, seed: 0x5a20 }),
        Voice::Veena => jawari(note_to_hz(note), rate, Jawari { brightness: 0.45, seconds: 3.0, buzz: 0.45, bloom: 0.04, jiva: 2_000.0, body: 500.0, sympathetic: 0.25, seed: 0x7ee4 }),
        Voice::Tanpura => jawari(note_to_hz(note), rate, Jawari { brightness: 0.2, seconds: 3.5, buzz: 0.9, bloom: 0.3, jiva: 1_800.0, body: 400.0, sympathetic: 0.0, seed: 0x7a49 }),
        Voice::Ektara => jawari(note_to_hz(note), rate, Jawari { brightness: 0.5, seconds: 1.3, buzz: 0.25, bloom: 0.01, jiva: 2_200.0, body: 700.0, sympathetic: 0.0, seed: 0xe17a }),
        Voice::Tumbi => jawari(note_to_hz(note), rate, Jawari { brightness: 0.9, seconds: 0.8, buzz: 0.2, bloom: 0.005, jiva: 4_000.0, body: 2_000.0, sympathetic: 0.0, seed: 0x70b1 }),
        Voice::Sarangi => sarangi(note_to_hz(note), rate),
        Voice::Santoor => santoor(note_to_hz(note), rate),
        Voice::Bansuri => bansuri(note_to_hz(note), rate),
        Voice::Shehnai => reed(note_to_hz(note), rate, Reed { formant: 1_800.0, odd_only: false, breath: 0.08, seconds: 1.4, vibrato: 0.008, vibrato_hz: 5.5, seed: 0x5e4a }),
        Voice::Nadaswaram => reed(note_to_hz(note), rate, Reed { formant: 1_200.0, odd_only: false, breath: 0.07, seconds: 1.6, vibrato: 0.006, vibrato_hz: 5.0, seed: 0xadaa }),
        Voice::Pungi => reed(note_to_hz(note), rate, Reed { formant: 900.0, odd_only: true, breath: 0.05, seconds: 1.4, vibrato: 0.01, vibrato_hz: 7.0, seed: 0x9091 }),
        Voice::Harmonium => harmonium(note_to_hz(note), rate),
        Voice::Tabla => tabla(note_to_hz(note), rate),
        Voice::Bayan => bayan(note_to_hz(note), rate),
        Voice::Mridangam => mridangam(note_to_hz(note), rate),
        Voice::Shankh => shankh(note_to_hz(note), rate),
        Voice::Dhol => dhol(rate),
        Voice::DholTilli => dhol_tilli(rate),
        Voice::Dholak => dholak(rate),
        Voice::Ghatam => ghatam(rate),
        Voice::Kanjira => kanjira(rate),
        Voice::Manjira => manjira(rate),
    };
    declick_tail(&mut out, rate);
    normalize(&mut out, HIT_PEAK);
    out
}

fn frames(seconds: f32, rate: f32) -> usize {
    (seconds * rate).round() as usize
}

/// A short linear attack, so a hit never starts on a step from silence.
fn attack(t: f32, seconds: f32) -> f32 {
    (t / seconds).min(1.0)
}

fn kick(rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0x4b1c);
    let mut phase = 0.0f32;
    (0..frames(0.5, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // A fast pitch drop is what makes a sine sound like a kick.
            let freq = 48.0 + 120.0 * (-t / 0.035).exp();
            phase = (phase + TAU * freq / rate) % TAU;
            let body = phase.sin() * (-t * 7.5).exp();
            let click = noise.next() * (-t * 900.0).exp() * 0.35;
            ((body + click) * 1.6).tanh() * attack(t, 0.0008)
        })
        .collect()
}

fn bass_808(freq: f32, rate: f32) -> Vec<f32> {
    let mut phase = 0.0f32;
    (0..frames(1.6, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // Starts a little sharp and glides to pitch, like a struck 808.
            let f = freq * (1.0 + 0.9 * (-t / 0.018).exp());
            phase = (phase + TAU * f / rate) % TAU;
            let amp = (-t * 2.0).exp() * attack(t, 0.002);
            // Gentle saturation adds the harmonics that let it read on small speakers.
            (phase.sin() * amp * 2.2).tanh()
        })
        .collect()
}

fn snare(rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0x5a2e);
    let mut highpass = Biquad::highpass(1_400.0, 0.7, rate);
    (0..frames(0.3, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let tone = (TAU * 185.0 * t).sin() * (-t * 28.0).exp() * 0.55
                + (TAU * 330.0 * t).sin() * (-t * 34.0).exp() * 0.3;
            let rattle = highpass.process(noise.next()) * (-t * 16.0).exp();
            (tone + rattle) * attack(t, 0.0008)
        })
        .collect()
}

fn clap(rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0xc1a9);
    let mut band = Biquad::bandpass(1_250.0, 0.9, rate);
    // A clap is several hands a few milliseconds apart, then the room.
    let bursts = [0.0f32, 0.010, 0.021];
    (0..frames(0.35, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let mut envelope: f32 = bursts
                .iter()
                .filter(|start| t >= **start)
                .map(|start| (-(t - start) * 260.0).exp())
                .sum();
            if t >= 0.03 {
                envelope += (-(t - 0.03) * 13.0).exp() * 0.7;
            }
            band.process(noise.next()) * envelope * attack(t, 0.0008)
        })
        .collect()
}

/// Closed and open hats differ only in length and decay.
fn hat(rate: f32, seconds: f32, decay: f32) -> Vec<f32> {
    // The 808's six detuned square oscillators give the metallic ring.
    const METAL: [f32; 6] = [263.0, 400.0, 421.0, 474.0, 587.0, 845.0];
    let mut noise = Noise::new(0x4a75);
    let mut highpass = Biquad::highpass(7_000.0, 0.7, rate);
    let mut band = Biquad::bandpass(10_000.0, 1.2, rate);
    (0..frames(seconds, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let metal: f32 = METAL
                .iter()
                .map(|f| if (TAU * f * 1.7 * t).sin() >= 0.0 { 1.0 } else { -1.0 })
                .sum::<f32>()
                / METAL.len() as f32;
            let raw = metal * 0.55 + noise.next() * 0.45;
            band.process(highpass.process(raw)) * (-t * decay).exp() * attack(t, 0.0005)
        })
        .collect()
}

fn chime(freq: f32, rate: f32) -> Vec<f32> {
    (0..frames(1.8, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // FM: a modulator at a non-integer ratio gives the inharmonic,
            // bell-like spectrum, and its index fading makes the tone mellow out.
            let index = 3.0 * (-t * 5.0).exp() + 0.3;
            let modulator = (TAU * freq * 3.5 * t).sin();
            let carrier = (TAU * freq * t + index * modulator).sin();
            let partial = (TAU * freq * 2.76 * t).sin() * (-t * 6.0).exp() * 0.3;
            // Decays in well under a bar at hip hop tempos, so repeated hits
            // stay distinct instead of smearing into a drone.
            (carrier * (-t * 3.2).exp() + partial) * attack(t, 0.002)
        })
        .collect()
}

fn rim(rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0x7135);
    let mut band = Biquad::bandpass(2_200.0, 2.0, rate);
    (0..frames(0.12, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let tone = (TAU * 1_700.0 * t).sin() * 0.6 + (TAU * 820.0 * t).sin() * 0.4;
            let click = band.process(noise.next()) * (-t * 400.0).exp();
            (tone * (-t * 60.0).exp() + click) * attack(t, 0.0005)
        })
        .collect()
}

fn tom(freq: f32, rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0x7033);
    let mut phase = 0.0f32;
    (0..frames(0.7, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // Like the kick, but higher and with a gentler drop, so it sings.
            let f = freq * (1.0 + 0.6 * (-t / 0.05).exp());
            phase = (phase + TAU * f / rate) % TAU;
            let body = phase.sin() * (-t * 6.0).exp();
            let stick = noise.next() * (-t * 300.0).exp() * 0.25;
            ((body + stick) * 1.3).tanh() * attack(t, 0.001)
        })
        .collect()
}

fn shaker(rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0x5ac3);
    let mut highpass = Biquad::highpass(5_000.0, 0.7, rate);
    (0..frames(0.15, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // Swells in, then falls away: beads moving, not a stick hitting.
            let envelope = attack(t, 0.02) * (-(t - 0.02).max(0.0) * 35.0).exp();
            highpass.process(noise.next()) * envelope
        })
        .collect()
}

fn cowbell(rate: f32) -> Vec<f32> {
    let mut band = Biquad::bandpass(800.0, 1.5, rate);
    (0..frames(0.4, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // The 808 cowbell: two square waves a fifth-ish apart, band-passed.
            let square = |f: f32| if (TAU * f * t).sin() >= 0.0 { 1.0 } else { -1.0 };
            let raw = (square(540.0) + square(800.0)) * 0.5;
            let envelope = 0.6 * (-t * 40.0).exp() + 0.4 * (-t * 9.0).exp();
            band.process(raw) * envelope * attack(t, 0.0005)
        })
        .collect()
}

/// A gain that falls linearly to zero over the last `release` seconds of a
/// `length`-second note, so sustained voices end smoothly rather than cut.
fn release(t: f32, length: f32, release: f32) -> f32 {
    ((length - t) / release).clamp(0.0, 1.0)
}

fn piano(freq: f32, rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0x91a0);
    let mut hammer = Biquad::bandpass(2_500.0, 0.8, rate);
    let nyquist = rate * 0.45;
    // Stiff strings put the partials slightly sharp of whole multiples.
    let partials: Vec<(f32, f32, f32)> = (1..=10)
        .map(|n| {
            let n = n as f32;
            let f = freq * n * (1.0 + 0.0004 * n * n).sqrt();
            let amp = if f < nyquist { 1.0 / n.powf(1.3) } else { 0.0 };
            // Higher partials die away first, so the tone darkens as it rings.
            (f, amp, 1.2 + 0.7 * n + freq / 400.0)
        })
        .collect();
    (0..frames(2.5, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let strings: f32 = partials
                .iter()
                .map(|(f, amp, decay)| (TAU * f * t).sin() * amp * (-t * decay).exp())
                .sum();
            let thump = hammer.process(noise.next()) * (-t * 120.0).exp() * 0.15;
            (strings + thump) * attack(t, 0.002) * release(t, 2.5, 0.3)
        })
        .collect()
}

fn electric_piano(freq: f32, rate: f32) -> Vec<f32> {
    (0..frames(2.0, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // A 1:1 FM pair for the warm body, and a high, fast-fading tine
            // partial for the bell at the front of a Rhodes note.
            let index = 1.6 * (-t * 3.0).exp() + 0.2;
            let body = (TAU * freq * t + index * (TAU * freq * t).sin()).sin();
            let tine = (TAU * freq * 14.0 * t).sin() * (-t * 40.0).exp() * 0.25;
            let tremolo = 1.0 + 0.08 * (TAU * 4.5 * t).sin();
            (body * (-t * 1.6).exp() * tremolo + tine)
                * attack(t, 0.002)
                * release(t, 2.0, 0.3)
        })
        .collect()
}

/// Karplus-Strong plucked string: a burst of noise circulating through a
/// damped delay line one period long. `brightness` (0–1) sets how much top
/// the pluck starts with: a pick on a guitar, a thumb on a bass.
fn pluck(freq: f32, rate: f32, brightness: f32, seconds: f32, seed: u32) -> Vec<f32> {
    // The averaging filter in the loop adds half a sample of delay.
    let period = ((rate / freq) - 0.5).round().max(2.0) as usize;
    let mut noise = Noise::new(seed);
    let mut smooth = 0.0f32;
    let mut line: Vec<f32> = (0..period)
        .map(|_| {
            smooth += (noise.next() - smooth) * brightness;
            smooth
        })
        .collect();
    let mut body = Biquad::lowpass(freq * 6.0 + 800.0, 0.7, rate);
    let mut index = 0;
    (0..frames(seconds, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let current = line[index];
            let next = line[(index + 1) % period];
            line[index] = (current + next) * 0.5 * 0.998;
            index = (index + 1) % period;
            body.process(current) * attack(t, 0.001) * release(t, seconds, 0.2)
        })
        .collect()
}

fn organ(freq: f32, rate: f32) -> Vec<f32> {
    // Drawbars: the fundamental and a few harmonics, held steady.
    const DRAWBARS: [(f32, f32); 5] = [(1.0, 1.0), (2.0, 0.6), (3.0, 0.45), (4.0, 0.3), (6.0, 0.15)];
    let nyquist = rate * 0.45;
    (0..frames(1.2, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let vibrato = 1.0 + 0.003 * (TAU * 6.5 * t).sin();
            let tone: f32 = DRAWBARS
                .iter()
                .filter(|(ratio, _)| freq * ratio < nyquist)
                .map(|(ratio, level)| (TAU * freq * ratio * vibrato * t).sin() * level)
                .sum();
            // The percussive "key click" partial that fades straight away.
            let percussion = (TAU * freq * 3.0 * t).sin() * (-t * 12.0).exp() * 0.35;
            (tone + percussion) * attack(t, 0.005) * release(t, 1.2, 0.08)
        })
        .collect()
}

/// A naive sawtooth from a phase in 0..1. Aliasing is tamed by the filters
/// each voice runs it through.
fn saw(phase: f32) -> f32 {
    phase * 2.0 - 1.0
}

fn strings(freq: f32, rate: f32) -> Vec<f32> {
    // Three slightly detuned saws: the chorus of a section rather than one player.
    let detune = [0.997f32, 1.0, 1.0035];
    let mut phases = [0.0f32, 0.33, 0.67];
    let mut lowpass = Biquad::lowpass((freq * 5.0).clamp(1_200.0, 5_000.0), 0.7, rate);
    (0..frames(2.0, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let vibrato = 1.0 + 0.004 * (TAU * 5.2 * t).sin() * attack(t, 0.4);
            let mut tone = 0.0;
            for (phase, d) in phases.iter_mut().zip(detune) {
                *phase = (*phase + freq * d * vibrato / rate).fract();
                tone += saw(*phase);
            }
            lowpass.process(tone / 3.0) * attack(t, 0.12) * release(t, 2.0, 0.6)
        })
        .collect()
}

fn brass(freq: f32, rate: f32) -> Vec<f32> {
    let mut phase = 0.0f32;
    let mut lowpass = Biquad::lowpass(freq * 2.0, 1.0, rate);
    (0..frames(1.0, rate))
        .map(|i| {
            let t = i as f32 / rate;
            phase = (phase + freq / rate).fract();
            // The filter opens as the player blows in, which is the "blat".
            let cutoff = freq * (2.0 + 6.0 * (1.0 - (-t * 18.0).exp()) * (-t * 1.5).exp() + 2.0);
            lowpass.set_lowpass(cutoff, 1.0, rate);
            lowpass.process(saw(phase)) * attack(t, 0.03) * release(t, 1.0, 0.15)
        })
        .collect()
}

fn flute(freq: f32, rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0xf107);
    let mut breath = Biquad::bandpass(freq * 2.0, 1.5, rate);
    let mut phase = 0.0f32;
    (0..frames(1.4, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // Vibrato comes in after the note has settled, as a player's does.
            let vibrato = 1.0 + 0.006 * (TAU * 5.0 * t).sin() * attack(t, 0.3);
            phase = (phase + TAU * freq * vibrato / rate) % TAU;
            let tone = phase.sin() + (2.0 * phase).sin() * 0.15 + (3.0 * phase).sin() * 0.05;
            let air = breath.process(noise.next()) * (0.15 + 0.5 * (-t * 20.0).exp());
            (tone + air) * attack(t, 0.06) * release(t, 1.4, 0.25)
        })
        .collect()
}

fn marimba(freq: f32, rate: f32) -> Vec<f32> {
    let nyquist = rate * 0.45;
    // Marimba bars are carved so the strong overtones sit at 4x and ~10x.
    let partials = [(1.0f32, 1.0f32, 5.0f32), (4.0, 0.35, 18.0), (9.8, 0.12, 40.0)];
    (0..frames(1.0, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let tone: f32 = partials
                .iter()
                .filter(|(ratio, _, _)| freq * ratio < nyquist)
                .map(|(ratio, amp, decay)| (TAU * freq * ratio * t).sin() * amp * (-t * decay).exp())
                .sum();
            tone * attack(t, 0.001)
        })
        .collect()
}

fn synth_lead(freq: f32, rate: f32) -> Vec<f32> {
    let mut phases = [0.0f32, 0.5];
    let mut lowpass = Biquad::lowpass((freq * 8.0).min(8_000.0), 1.4, rate);
    (0..frames(0.9, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // A square and a slightly sharp saw: buzzy, and it cuts through.
            phases[0] = (phases[0] + freq / rate).fract();
            phases[1] = (phases[1] + freq * 1.005 / rate).fract();
            let square = if phases[0] < 0.5 { 1.0 } else { -1.0 };
            let tone = square * 0.6 + saw(phases[1]) * 0.4;
            lowpass.process(tone) * attack(t, 0.005) * release(t, 0.9, 0.12)
        })
        .collect()
}

/// How a bowed string is played: how bright the bow makes it, where the
/// wooden body's resonance sits, and how wide the player's vibrato is.
struct Bow {
    /// Lowpass cutoff as a multiple of the note.
    bright: f32,
    body: f32,
    vibrato: f32,
    seconds: f32,
    seed: u32,
}

/// A single bowed string: a sawtooth (the stick-slip motion of the bow),
/// a little bow hiss and a body resonance. Unlike `strings` it is one player,
/// so there is no chorus.
fn bowed(freq: f32, rate: f32, bow: Bow) -> Vec<f32> {
    let mut noise = Noise::new(bow.seed);
    let mut lowpass = Biquad::lowpass((freq * bow.bright).clamp(600.0, 9_000.0), 0.7, rate);
    let mut body = Biquad::bandpass(bow.body, 1.2, rate);
    let mut hiss = Biquad::bandpass((freq * 3.0).min(6_000.0), 2.0, rate);
    let mut phase = 0.0f32;
    (0..frames(bow.seconds, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let vibrato = 1.0 + bow.vibrato * (TAU * 5.5 * t).sin() * attack(t, 0.35);
            phase = (phase + freq * vibrato / rate).fract();
            let string = lowpass.process(saw(phase));
            let tone = string + body.process(string) * 0.6;
            // The bow scratches as it bites, then settles into the note.
            let scratch = hiss.process(noise.next()) * (0.04 + 0.3 * (-t * 25.0).exp());
            (tone + scratch) * attack(t, 0.07) * release(t, bow.seconds, 0.3)
        })
        .collect()
}

fn harp(freq: f32, rate: f32) -> Vec<f32> {
    // A soft, round pluck (the finger, not a pick) that rings a long time,
    // plus a pure sine to give it the harp's glassy fundamental.
    let string = pluck(freq, rate, 0.25, 2.5, 0x4a29);
    string
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let t = i as f32 / rate;
            s + (TAU * freq * t).sin() * (-t * 1.8).exp() * 0.25 * attack(t, 0.003)
        })
        .collect()
}

/// A double or single reed, built from harmonics shaped by one formant.
struct Reed {
    /// Where the instrument's tone colour peaks, in Hz.
    formant: f32,
    /// The clarinet's cylindrical bore all but drops the even harmonics.
    odd_only: bool,
    breath: f32,
    seconds: f32,
    /// Vibrato depth (a fraction of the pitch) and speed.
    vibrato: f32,
    vibrato_hz: f32,
    seed: u32,
}

fn reed(freq: f32, rate: f32, reed: Reed) -> Vec<f32> {
    let mut noise = Noise::new(reed.seed);
    let mut air = Biquad::bandpass(reed.formant, 1.0, rate);
    let nyquist = rate * 0.45;
    let harmonics: Vec<(f32, f32)> = (1..=16)
        .filter_map(|k: u32| {
            let n = k as f32;
            let f = freq * n;
            if f >= nyquist {
                return None;
            }
            let even = k.is_multiple_of(2);
            let base = if reed.odd_only && even { 0.05 } else { 1.0 } / n.sqrt();
            // Bell-shaped boost around the formant, on a log-frequency scale.
            let octaves = (f / reed.formant).log2();
            let boost = 0.3 + (-octaves * octaves * 1.5).exp();
            Some((f, base * boost))
        })
        .collect();
    let mut phase = 0.0f32;
    (0..frames(reed.seconds, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let vibrato = 1.0 + reed.vibrato * (TAU * reed.vibrato_hz * t).sin() * attack(t, 0.4);
            phase = (phase + freq * vibrato / rate).fract();
            let tone: f32 = harmonics
                .iter()
                .map(|(f, amp)| (TAU * phase * f / freq).sin() * amp)
                .sum();
            let breath = air.process(noise.next()) * reed.breath * 4.0;
            (tone + breath) * attack(t, 0.04) * release(t, reed.seconds, 0.2)
        })
        .collect()
}

/// A brass instrument: how far the filter opens on the attack (`open`) and
/// where it settles (`rest`), both as multiples of the note. A trumpet opens
/// wide and bright; a horn stays dark and mellow.
struct Horn {
    open: f32,
    rest: f32,
    attack: f32,
    seconds: f32,
}

fn horn(freq: f32, rate: f32, horn: Horn) -> Vec<f32> {
    let mut phase = 0.0f32;
    let mut lowpass = Biquad::lowpass(freq * horn.rest, 0.9, rate);
    (0..frames(horn.seconds, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let vibrato = 1.0 + 0.003 * (TAU * 5.0 * t).sin() * attack(t, 0.5);
            phase = (phase + freq * vibrato / rate).fract();
            let swell = (1.0 - (-t / horn.attack).exp()) * (-t * 2.0).exp();
            lowpass.set_lowpass(freq * (horn.rest + horn.open * swell), 0.9, rate);
            lowpass.process(saw(phase)) * attack(t, horn.attack) * release(t, horn.seconds, 0.15)
        })
        .collect()
}

fn timpani(freq: f32, rate: f32) -> Vec<f32> {
    let mut noise = Noise::new(0x7177);
    let mut thud = Biquad::lowpass(400.0, 0.7, rate);
    // The kettle tunes the drumhead's modes to a nearly harmonic series,
    // which is why a timpani has a clear pitch where a tom only hints at one.
    let modes = [(1.0f32, 1.0f32, 2.2f32), (1.99, 0.4, 3.5), (3.01, 0.2, 5.0)];
    let nyquist = rate * 0.45;
    (0..frames(2.0, rate))
        .map(|i| {
            let t = i as f32 / rate;
            // The head is tightest right after the strike, so it starts a touch sharp.
            let bend = 1.0 + 0.015 * (-t * 30.0).exp();
            let tone: f32 = modes
                .iter()
                .filter(|(ratio, _, _)| freq * ratio < nyquist)
                .map(|(ratio, amp, decay)| (TAU * freq * ratio * bend * t).sin() * amp * (-t * decay).exp())
                .sum();
            let mallet = thud.process(noise.next()) * (-t * 60.0).exp() * 0.6;
            (tone + mallet) * attack(t, 0.002)
        })
        .collect()
}

/// A struck bar or plate: sine partials, each with its own decay.
fn struck(freq: f32, rate: f32, partials: &[(f32, f32, f32)], seconds: f32) -> Vec<f32> {
    let nyquist = rate * 0.45;
    (0..frames(seconds, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let tone: f32 = partials
                .iter()
                .filter(|(ratio, _, _)| freq * ratio < nyquist)
                .map(|(ratio, amp, decay)| (TAU * freq * ratio * t).sin() * amp * (-t * decay).exp())
                .sum();
            tone * attack(t, 0.001)
        })
        .collect()
}

fn glockenspiel(freq: f32, rate: f32) -> Vec<f32> {
    // Steel bars: bright, inharmonic overtones and a long ring.
    struck(freq, rate, &[(1.0, 1.0, 1.6), (2.76, 0.25, 6.0), (5.4, 0.15, 12.0), (8.93, 0.08, 20.0)], 2.2)
}

fn xylophone(freq: f32, rate: f32) -> Vec<f32> {
    // Like the marimba, but its bars are tuned to a twelfth (3x) and stop
    // ringing much sooner: dry and woody.
    let mut noise = Noise::new(0x3710);
    let mut click = Biquad::bandpass((freq * 4.0).min(8_000.0), 1.5, rate);
    let bars = struck(freq, rate, &[(1.0, 1.0, 9.0), (3.0, 0.45, 20.0), (6.0, 0.12, 40.0)], 0.6);
    bars.iter()
        .enumerate()
        .map(|(i, s)| {
            let t = i as f32 / rate;
            s + click.process(noise.next()) * (-t * 400.0).exp() * 0.3
        })
        .collect()
}

fn celesta(freq: f32, rate: f32) -> Vec<f32> {
    // Hammered steel plates over wooden resonators: a sweet, almost pure tone.
    struck(freq, rate, &[(1.0, 1.0, 2.4), (2.0, 0.25, 4.0), (4.0, 0.12, 8.0)], 1.8)
}

/// An Indian plucked string. What makes a sitar a sitar is the jawari: a
/// wide, gently curved bridge the string grazes as it vibrates, which turns a
/// plain pluck into a bright, sustained buzz (the "jiva", life, of the tone).
struct Jawari {
    brightness: f32,
    seconds: f32,
    /// How loud the bridge buzz is next to the string.
    buzz: f32,
    /// How long the buzz takes to come in: instant on a sitar, a slow bloom on
    /// a tanpura.
    bloom: f32,
    /// Where the buzz is centred, in Hz.
    jiva: f32,
    /// The gourd or skin body's resonance, in Hz.
    body: f32,
    /// How much the sympathetic strings (taraf) ring along, an octave up.
    sympathetic: f32,
    seed: u32,
}

fn jawari(freq: f32, rate: f32, j: Jawari) -> Vec<f32> {
    let string = pluck(freq, rate, j.brightness, j.seconds, j.seed);
    let taraf = if j.sympathetic > 0.0 {
        pluck(freq * 2.0, rate, 0.3, j.seconds, j.seed ^ 0x5a5a)
    } else {
        vec![0.0; string.len()]
    };
    let mut jiva = Biquad::bandpass(j.jiva, 0.9, rate);
    let mut body = Biquad::bandpass(j.body, 1.0, rate);
    // Follows the string's level, so the buzz stays equally rich as it fades.
    let hold = (-1.0 / (0.02 * rate)).exp();
    let mut level = 0.0f32;
    string
        .iter()
        .zip(&taraf)
        .enumerate()
        .map(|(i, (s, sym))| {
            let t = i as f32 / rate;
            level = s.abs().max(level * hold);
            // Hard-driving the string against its own level gives a near-square
            // wave with the same period: the grazing bridge's harmonics.
            let grazed = (8.0 * s / (level + 1e-4)).tanh() * level;
            let buzz = jiva.process(grazed) * j.buzz * attack(t, j.bloom);
            let sympathetic = sym * j.sympathetic * attack(t, 0.15);
            s + body.process(*s) * 0.4 + buzz + sympathetic
        })
        .collect()
}

fn sarangi(freq: f32, rate: f32) -> Vec<f32> {
    // A bowed gut string with a wide, singing vibrato, a nasal skin-covered
    // body, and dozens of sympathetic strings that shimmer in behind it.
    const SECONDS: f32 = 1.8;
    let bow = bowed(freq, rate, Bow { bright: 6.0, body: 1_300.0, vibrato: 0.01, seconds: SECONDS, seed: 0x5a6a });
    let mut nasal = Biquad::bandpass(2_400.0, 1.5, rate);
    let nyquist = rate * 0.45;
    bow.iter()
        .enumerate()
        .map(|(i, s)| {
            let t = i as f32 / rate;
            let shimmer: f32 = [(2.0f32, 0.08f32), (3.0, 0.05), (4.0, 0.03)]
                .iter()
                .filter(|(ratio, _)| freq * ratio < nyquist)
                .map(|(ratio, amp)| (TAU * freq * ratio * t).sin() * amp)
                .sum();
            s + nasal.process(*s) * 0.5 + shimmer * attack(t, 0.3) * release(t, SECONDS, 0.3)
        })
        .collect()
}

fn santoor(freq: f32, rate: f32) -> Vec<f32> {
    // A hammered dulcimer: each note is a course of strings tuned a hair
    // apart, so a struck note shimmers as they beat against each other.
    const COURSE: [f32; 3] = [0.9985, 1.0, 1.0015];
    let mut noise = Noise::new(0x5a47);
    let mut hammer = Biquad::bandpass(4_000.0, 1.0, rate);
    let nyquist = rate * 0.45;
    let partials: Vec<(f32, f32, f32)> = (1..=8)
        .flat_map(|n| {
            let n = n as f32;
            COURSE.iter().map(move |d| (freq * n * d, 1.0 / n.powf(1.1), 2.0 + 1.2 * n))
        })
        .filter(|(f, _, _)| *f < nyquist)
        .collect();
    (0..frames(1.8, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let strings: f32 = partials
                .iter()
                .map(|(f, amp, decay)| (TAU * f * t).sin() * amp * (-t * decay).exp())
                .sum();
            let mallet = hammer.process(noise.next()) * (-t * 300.0).exp() * 0.6;
            (strings / COURSE.len() as f32 + mallet) * attack(t, 0.001)
        })
        .collect()
}

fn bansuri(freq: f32, rate: f32) -> Vec<f32> {
    // Bamboo flute: breathier and rounder than the concert flute, sliding up
    // into each note (meend) and with a slow, wide vibrato.
    const SECONDS: f32 = 1.6;
    let mut noise = Noise::new(0xba45);
    let mut breath = Biquad::bandpass(freq * 1.5, 0.8, rate);
    let mut phase = 0.0f32;
    (0..frames(SECONDS, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let slide = 2f32.powf(-(-t / 0.02).exp() / 12.0);
            let vibrato = 1.0 + 0.008 * (TAU * 4.5 * t).sin() * attack(t, 0.4);
            phase = (phase + TAU * freq * slide * vibrato / rate) % TAU;
            let tone = phase.sin() + (2.0 * phase).sin() * 0.1 + (3.0 * phase).sin() * 0.03;
            let air = breath.process(noise.next()) * (0.3 + 0.6 * (-t * 12.0).exp());
            (tone + air) * attack(t, 0.08) * release(t, SECONDS, 0.3)
        })
        .collect()
}

fn harmonium(freq: f32, rate: f32) -> Vec<f32> {
    // Free reeds pumped by a hand bellows: two reed banks a little apart (so
    // they beat) plus an octave coupler, with the pressure never quite steady.
    const SECONDS: f32 = 1.5;
    const REEDS: [(f32, f32); 3] = [(1.0, 0.5), (1.0025, 0.35), (2.0, 0.25)];
    let mut phases = [0.0f32, 0.4, 0.7];
    let mut lowpass = Biquad::lowpass((freq * 6.0).clamp(1_500.0, 7_000.0), 0.8, rate);
    let mut nasal = Biquad::bandpass(1_200.0, 0.8, rate);
    (0..frames(SECONDS, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let mut raw = 0.0;
            for (phase, (ratio, level)) in phases.iter_mut().zip(REEDS) {
                *phase = (*phase + freq * ratio / rate).fract();
                raw += saw(*phase) * level;
            }
            let tone = lowpass.process(raw);
            let pressure = 1.0 + 0.03 * (TAU * 1.3 * t).sin();
            (tone + nasal.process(tone) * 0.5) * pressure * attack(t, 0.04) * release(t, SECONDS, 0.12)
        })
        .collect()
}

/// A tuned hand drum: drumhead modes, each with its own decay, a pitch that
/// starts a touch sharp, and the slap of the fingers.
fn hand_drum(freq: f32, rate: f32, modes: &[(f32, f32, f32)], slap: f32, seconds: f32, seed: u32) -> Vec<f32> {
    let mut noise = Noise::new(seed);
    let mut fingers = Biquad::bandpass(3_000.0, 0.7, rate);
    let nyquist = rate * 0.45;
    (0..frames(seconds, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let bend = 1.0 + 0.02 * (-t * 40.0).exp();
            let tone: f32 = modes
                .iter()
                .filter(|(ratio, _, _)| freq * ratio < nyquist)
                .map(|(ratio, amp, decay)| (TAU * freq * ratio * bend * t).sin() * amp * (-t * decay).exp())
                .sum();
            let hit = fingers.process(noise.next()) * (-t * 250.0).exp() * slap;
            (tone + hit) * attack(t, 0.001)
        })
        .collect()
}

fn tabla(freq: f32, rate: f32) -> Vec<f32> {
    // The black syahi paste loads the head so its first modes fall on a
    // harmonic series (C. V. Raman's finding): that is why the tabla rings
    // with a clear pitch, the "na" and "tin" strokes.
    hand_drum(freq, rate, &[(1.0, 1.0, 3.5), (2.0, 0.5, 5.0), (3.0, 0.35, 7.0), (4.0, 0.2, 10.0), (5.0, 0.12, 14.0)], 0.5, 1.2, 0x7ab1)
}

fn mridangam(freq: f32, rate: f32) -> Vec<f32> {
    // Also harmonically loaded, but drier and sharper than the tabla, with
    // the deep "thom" of the left head underneath.
    let mut noise = Noise::new(0x3d24);
    let mut thom = Biquad::lowpass(180.0, 0.9, rate);
    let head = hand_drum(freq, rate, &[(1.0, 1.0, 6.0), (2.0, 0.55, 8.0), (3.0, 0.4, 11.0), (4.0, 0.25, 15.0)], 0.6, 0.9, 0x3d23);
    head.iter()
        .enumerate()
        .map(|(i, s)| {
            let t = i as f32 / rate;
            s + thom.process(noise.next()) * (-t * 30.0).exp() * 1.5 * attack(t, 0.002)
        })
        .collect()
}

fn bayan(freq: f32, rate: f32) -> Vec<f32> {
    // The tabla's bass drum. The player's wrist presses into the head, so the
    // pitch swoops up into the note: the "ghe" stroke.
    let mut noise = Noise::new(0xba1a);
    let mut thump = Biquad::lowpass(300.0, 0.7, rate);
    let mut phase = 0.0f32;
    (0..frames(1.4, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let f = freq * 2f32.powf(-2.0 * (-t / 0.03).exp() / 12.0);
            phase = (phase + TAU * f / rate) % TAU;
            let body = (phase.sin() + (2.0 * phase).sin() * 0.25) * (-t * 2.5).exp();
            let hit = thump.process(noise.next()) * (-t * 80.0).exp() * 0.4;
            ((body + hit) * 1.5).tanh() * attack(t, 0.002)
        })
        .collect()
}

fn shankh(freq: f32, rate: f32) -> Vec<f32> {
    // The conch is blown like a horn: a slow swell to a dark, steady tone with
    // a breathy edge, the pitch rising a little as the lips tighten.
    const SECONDS: f32 = 1.8;
    let mut noise = Noise::new(0x5a4c);
    let mut breath = Biquad::bandpass((freq * 3.0).min(6_000.0), 1.2, rate);
    let mut lowpass = Biquad::lowpass(freq * 1.5, 1.2, rate);
    let mut phase = 0.0f32;
    (0..frames(SECONDS, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let rise = 1.0 - 0.03 * (-t / 0.05).exp();
            let vibrato = 1.0 + 0.003 * (TAU * 4.0 * t).sin() * attack(t, 0.5);
            phase = (phase + freq * rise * vibrato / rate).fract();
            lowpass.set_lowpass(freq * (1.5 + 2.0 * attack(t, 0.3)), 1.2, rate);
            let tone = lowpass.process(saw(phase));
            let air = breath.process(noise.next()) * 0.6;
            (tone + air) * attack(t, 0.15) * release(t, SECONDS, 0.3)
        })
        .collect()
}

fn dhol(rate: f32) -> Vec<f32> {
    // The dhol's big bass head, struck with a bent stick: a deep, booming
    // drop with a skin slap on top. The heartbeat of bhangra.
    let mut noise = Noise::new(0xd401);
    let mut slap = Biquad::bandpass(800.0, 0.8, rate);
    let mut phase = 0.0f32;
    (0..frames(0.8, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let f = 62.0 + 90.0 * (-t / 0.05).exp();
            phase = (phase + TAU * f / rate) % TAU;
            let body = phase.sin() * (-t * 4.5).exp() + (2.3 * phase).sin() * (-t * 9.0).exp() * 0.3;
            let skin = slap.process(noise.next()) * (-t * 60.0).exp() * 0.5;
            ((body + skin) * 1.8).tanh() * attack(t, 0.001)
        })
        .collect()
}

fn dhol_tilli(rate: f32) -> Vec<f32> {
    // The dhol's treble head, cracked with a thin cane.
    let mut noise = Noise::new(0xd402);
    let mut crack = Biquad::bandpass(3_500.0, 0.9, rate);
    (0..frames(0.25, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let tone = (TAU * 420.0 * t).sin() * (-t * 25.0).exp() * 0.6
                + (TAU * 980.0 * t).sin() * (-t * 40.0).exp() * 0.3;
            let stick = crack.process(noise.next()) * (-t * 120.0).exp();
            (tone + stick) * attack(t, 0.0005)
        })
        .collect()
}

fn dholak(rate: f32) -> Vec<f32> {
    // A smaller, two-headed folk drum played with the hands: a round bass
    // that settles in pitch, and a bright treble slap.
    let mut noise = Noise::new(0xd0a1);
    let mut slap = Biquad::bandpass(2_500.0, 0.8, rate);
    let mut phase = 0.0f32;
    (0..frames(0.45, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let f = 105.0 * (1.0 + 0.3 * (-t / 0.03).exp());
            phase = (phase + TAU * f / rate) % TAU;
            let bass = phase.sin() * (-t * 7.0).exp() * 0.7;
            let treble = (TAU * 380.0 * t).sin() * (-t * 18.0).exp() * 0.4;
            let hand = slap.process(noise.next()) * (-t * 90.0).exp() * 0.5;
            ((bass + treble + hand) * 1.3).tanh() * attack(t, 0.001)
        })
        .collect()
}

fn ghatam(rate: f32) -> Vec<f32> {
    // A clay pot: the hollow "dum" of air in its mouth, the bright ring of
    // fired clay, and a hard fingertip click.
    let mut noise = Noise::new(0x6a7a);
    let mut click = Biquad::bandpass(4_000.0, 1.0, rate);
    let mut phase = 0.0f32;
    (0..frames(0.4, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let f = 160.0 * (1.0 + 0.1 * (-t / 0.01).exp());
            phase = (phase + TAU * f / rate) % TAU;
            let dum = phase.sin() * (-t * 14.0).exp() * 0.6;
            let clay = (TAU * 1_650.0 * t).sin() * (-t * 35.0).exp() * 0.35
                + (TAU * 2_900.0 * t).sin() * (-t * 55.0).exp() * 0.2;
            let tip = click.process(noise.next()) * (-t * 500.0).exp() * 0.5;
            (dum + clay + tip) * attack(t, 0.0005)
        })
        .collect()
}

fn kanjira(rate: f32) -> Vec<f32> {
    // A small frame drum of lizard skin with a single pair of jingles: a
    // bending skin tone and a short metallic rattle.
    let mut noise = Noise::new(0x4a21);
    let mut jingle = Biquad::highpass(6_000.0, 0.7, rate);
    let mut phase = 0.0f32;
    let shakes = [0.0f32, 0.012, 0.03];
    (0..frames(0.45, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let f = 230.0 * (1.0 + 0.35 * (-t / 0.02).exp());
            phase = (phase + TAU * f / rate) % TAU;
            let skin = phase.sin() * (-t * 12.0).exp() * 0.7;
            let rattle: f32 = shakes
                .iter()
                .filter(|start| t >= **start)
                .map(|start| (-(t - start) * 60.0).exp())
                .sum::<f32>()
                + (-t * 14.0).exp() * 0.3;
            (skin + jingle.process(noise.next()) * rattle * 0.5) * attack(t, 0.0005)
        })
        .collect()
}

fn manjira(rate: f32) -> Vec<f32> {
    // Small, thick bronze hand cymbals: a few strong, inharmonic high
    // partials that ring a long time after the clash.
    const PARTIALS: [(f32, f32, f32); 5] =
        [(2_680.0, 1.0, 2.5), (3_870.0, 0.7, 3.2), (5_210.0, 0.5, 4.0), (6_930.0, 0.35, 5.5), (8_450.0, 0.2, 7.0)];
    let mut noise = Noise::new(0x3a41);
    let mut clash = Biquad::highpass(4_000.0, 0.7, rate);
    let nyquist = rate * 0.45;
    (0..frames(1.4, rate))
        .map(|i| {
            let t = i as f32 / rate;
            let ring: f32 = PARTIALS
                .iter()
                .filter(|(f, _, _)| *f < nyquist)
                .map(|(f, amp, decay)| (TAU * f * t).sin() * amp * (-t * decay).exp())
                .sum();
            let hit = clash.process(noise.next()) * (-t * 40.0).exp() * 0.8;
            (ring * 0.4 + hit) * attack(t, 0.0005) * release(t, 1.4, 0.2)
        })
        .collect()
}

/// Fades the last few milliseconds so a hit never ends on a jump.
fn declick_tail(samples: &mut [f32], rate: f32) {
    let fade = frames(0.004, rate).min(samples.len());
    let len = samples.len();
    for (k, sample) in samples[len - fade..].iter_mut().enumerate() {
        *sample *= 1.0 - (k as f32 + 1.0) / fade as f32;
    }
}

fn normalize(samples: &mut [f32], target: f32) {
    let peak = samples.iter().fold(0.0f32, |m, s| m.max(s.abs()));
    if peak > 1e-9 {
        let scale = target / peak;
        samples.iter_mut().for_each(|s| *s *= scale);
    }
}

/// xorshift32: deterministic white noise, so every render of a pattern is
/// identical and no `rand` dependency is needed.
struct Noise(u32);

impl Noise {
    fn new(seed: u32) -> Self {
        Self(seed.max(1))
    }

    fn next(&mut self) -> f32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        (x as f32 / u32::MAX as f32) * 2.0 - 1.0
    }
}

/// A direct-form-I biquad (RBJ cookbook coefficients).
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    x1: f32,
    x2: f32,
    y1: f32,
    y2: f32,
}

impl Biquad {
    fn new(b: [f32; 3], a: [f32; 3]) -> Self {
        Self {
            b0: b[0] / a[0],
            b1: b[1] / a[0],
            b2: b[2] / a[0],
            a1: a[1] / a[0],
            a2: a[2] / a[0],
            x1: 0.0,
            x2: 0.0,
            y1: 0.0,
            y2: 0.0,
        }
    }

    fn params(freq: f32, q: f32, rate: f32) -> (f32, f32) {
        let w0 = TAU * freq.min(rate * 0.45) / rate;
        (w0.cos(), w0.sin() / (2.0 * q))
    }

    fn highpass(freq: f32, q: f32, rate: f32) -> Self {
        let (cos, alpha) = Self::params(freq, q, rate);
        Self::new(
            [(1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0],
            [1.0 + alpha, -2.0 * cos, 1.0 - alpha],
        )
    }

    fn lowpass(freq: f32, q: f32, rate: f32) -> Self {
        let (cos, alpha) = Self::params(freq, q, rate);
        Self::new(
            [(1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0],
            [1.0 + alpha, -2.0 * cos, 1.0 - alpha],
        )
    }

    /// Retunes a lowpass in place, keeping its state, for a sweeping filter.
    fn set_lowpass(&mut self, freq: f32, q: f32, rate: f32) {
        let fresh = Self::lowpass(freq, q, rate);
        self.b0 = fresh.b0;
        self.b1 = fresh.b1;
        self.b2 = fresh.b2;
        self.a1 = fresh.a1;
        self.a2 = fresh.a2;
    }

    fn bandpass(freq: f32, q: f32, rate: f32) -> Self {
        let (cos, alpha) = Self::params(freq, q, rate);
        Self::new([alpha, 0.0, -alpha], [1.0 + alpha, -2.0 * cos, 1.0 - alpha])
    }

    fn process(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.b1 * self.x1 + self.b2 * self.x2
            - self.a1 * self.y1
            - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: &[Voice] = &[
        Voice::Kick,
        Voice::Bass808,
        Voice::Snare,
        Voice::Clap,
        Voice::ClosedHat,
        Voice::OpenHat,
        Voice::Chime,
        Voice::Rim,
        Voice::Tom,
        Voice::Shaker,
        Voice::Cowbell,
        Voice::Piano,
        Voice::ElectricPiano,
        Voice::Guitar,
        Voice::Bass,
        Voice::Organ,
        Voice::Strings,
        Voice::Brass,
        Voice::Flute,
        Voice::Marimba,
        Voice::SynthLead,
        Voice::Violin,
        Voice::Viola,
        Voice::Cello,
        Voice::Contrabass,
        Voice::Pizzicato,
        Voice::Harp,
        Voice::Oboe,
        Voice::Clarinet,
        Voice::Bassoon,
        Voice::Trumpet,
        Voice::FrenchHorn,
        Voice::Trombone,
        Voice::Tuba,
        Voice::Timpani,
        Voice::Glockenspiel,
        Voice::Xylophone,
        Voice::Celesta,
        Voice::Sitar,
        Voice::Sarod,
        Voice::Veena,
        Voice::Tanpura,
        Voice::Sarangi,
        Voice::Santoor,
        Voice::Bansuri,
        Voice::Shehnai,
        Voice::Harmonium,
        Voice::Tabla,
        Voice::Bayan,
        Voice::Mridangam,
        Voice::Dhol,
        Voice::DholTilli,
        Voice::Dholak,
        Voice::Ghatam,
        Voice::Kanjira,
        Voice::Manjira,
        Voice::Ektara,
        Voice::Tumbi,
        Voice::Nadaswaram,
        Voice::Pungi,
        Voice::Shankh,
    ];

    const INSTRUMENTS: &[Voice] = &[
        Voice::Piano,
        Voice::ElectricPiano,
        Voice::Guitar,
        Voice::Bass,
        Voice::Organ,
        Voice::Strings,
        Voice::Brass,
        Voice::Flute,
        Voice::Marimba,
        Voice::SynthLead,
        Voice::Violin,
        Voice::Viola,
        Voice::Cello,
        Voice::Contrabass,
        Voice::Pizzicato,
        Voice::Harp,
        Voice::Oboe,
        Voice::Clarinet,
        Voice::Bassoon,
        Voice::Trumpet,
        Voice::FrenchHorn,
        Voice::Trombone,
        Voice::Tuba,
        Voice::Timpani,
        Voice::Glockenspiel,
        Voice::Xylophone,
        Voice::Celesta,
        Voice::Sitar,
        Voice::Sarod,
        Voice::Veena,
        Voice::Tanpura,
        Voice::Sarangi,
        Voice::Santoor,
        Voice::Bansuri,
        Voice::Shehnai,
        Voice::Harmonium,
        Voice::Tabla,
        Voice::Bayan,
        Voice::Mridangam,
        Voice::Ektara,
        Voice::Tumbi,
        Voice::Nadaswaram,
        Voice::Pungi,
        Voice::Shankh,
    ];

    /// The fundamental of `samples` by autocorrelation: the first lag (shortest
    /// period) that correlates nearly as well as the best one, so a strong
    /// overtone or a doubled period can't fool it.
    fn pitch(samples: &[f32], rate: f32) -> f32 {
        let lags = (rate / 1_000.0) as usize..(rate / 40.0) as usize;
        let corr = |lag: usize| -> f32 {
            samples.iter().zip(&samples[lag..]).map(|(a, b)| a * b).sum()
        };
        let scores: Vec<(usize, f32)> = lags.map(|lag| (lag, corr(lag))).collect();
        let best = scores.iter().fold(0.0f32, |m, (_, c)| m.max(*c));
        let peak = scores
            .windows(3)
            .find(|w| w[1].1 >= 0.9 * best && w[1].1 >= w[0].1 && w[1].1 >= w[2].1)
            .map(|w| w[1].0)
            .unwrap();
        rate / peak as f32
    }

    #[test]
    fn every_voice_renders_a_clean_normalised_hit() {
        for &voice in ALL {
            let hit = render(voice, 45.0, 44_100);
            assert!(!hit.is_empty(), "{voice:?} is empty");
            assert!(hit.iter().all(|s| s.is_finite()), "{voice:?} has NaN/inf");
            let peak = hit.iter().fold(0.0f32, |m, s| m.max(s.abs()));
            assert!((peak - HIT_PEAK).abs() < 1e-4, "{voice:?} peaks at {peak}");
            assert!(hit[0].abs() < 0.05, "{voice:?} starts with a click: {}", hit[0]);
            assert!(hit.last().unwrap().abs() < 1e-3, "{voice:?} ends with a click");
        }
    }

    #[test]
    fn renders_are_deterministic() {
        for &voice in ALL {
            assert_eq!(render(voice, 60.0, 44_100), render(voice, 60.0, 44_100));
        }
    }

    #[test]
    fn the_808_is_tuned_to_its_note() {
        // A1 = MIDI 33 = 55 Hz. Count zero crossings over the steady part.
        let hit = render(Voice::Bass808, 33.0, 44_100);
        let window = &hit[22_050..44_100]; // 0.5s – 1.0s, after the glide
        let crossings = window
            .windows(2)
            .filter(|w| (w[0] < 0.0) != (w[1] < 0.0))
            .count();
        let hz = crossings as f32 / 2.0 / 0.5;
        assert!((hz - 55.0).abs() < 2.0, "measured {hz} Hz");
    }

    #[test]
    fn instruments_play_the_note_asked_for() {
        // A3 = MIDI 57 = 220 Hz; E2 = 40 = 82.4 Hz for the bass.
        for &voice in INSTRUMENTS {
            let (note, want) = if voice == Voice::Bass { (40.0, 82.41) } else { (57.0, 220.0) };
            let hit = render(voice, note, 44_100);
            let window = &hit[4_410..4_410 + 8_820]; // 0.1s – 0.3s
            let hz = pitch(window, 44_100.0);
            let cents = 1_200.0 * (hz / want).log2();
            assert!(cents.abs() < 25.0, "{voice:?} plays {hz} Hz, wanted {want}");
        }
    }

    #[test]
    fn only_untuned_percussion_ignores_the_note() {
        assert!(!Voice::Kick.is_tuned());
        assert!(!Voice::Shaker.is_tuned());
        assert!(!Voice::Dhol.is_tuned());
        assert!(!Voice::Manjira.is_tuned());
        assert!(Voice::Tom.is_tuned());
        assert!(INSTRUMENTS.iter().all(|v| v.is_tuned()));
    }

    #[test]
    fn note_numbers_map_to_concert_pitch() {
        assert!((note_to_hz(69.0) - 440.0).abs() < 1e-3);
        assert!((note_to_hz(57.0) - 220.0).abs() < 1e-3);
    }
}
