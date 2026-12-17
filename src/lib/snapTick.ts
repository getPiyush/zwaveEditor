/**
 * The quiet tick heard when a dragged beat snaps to the grid or onto another
 * beat's edge. It is made in the front end with the Web Audio API, so it never
 * goes through the mixer or into the session.
 */

export type SnapKind = "edge" | "grid";

const TICK_KEY = "beat.snapTick";

/** How loud the tick is, as a gain: quiet enough to sit under the music. */
const TICK_GAIN = 0.05;
/** How long the tick rings, in seconds. */
const TICK_LENGTH = 0.035;
/** An edge snap ticks a little higher than a grid snap, so the two can be told apart. */
const TICK_PITCH: Record<SnapKind, number> = { grid: 1800, edge: 2600 };

let enabled = loadSnapTick();
let context: AudioContext | null = null;

/** Whether the tick is on, as last saved; on unless it was turned off. */
export function loadSnapTick(): boolean {
  try {
    return localStorage.getItem(TICK_KEY) !== "0";
  } catch {
    return true;
  }
}

export function isSnapTickOn(): boolean {
  return enabled;
}

/** Turns the tick on or off and remembers the choice. */
export function setSnapTick(on: boolean) {
  enabled = on;
  try {
    localStorage.setItem(TICK_KEY, on ? "1" : "0");
  } catch {
    /* Storage unavailable; the choice just is not remembered. */
  }
}

/**
 * Whether a drag that was snapped to `previous` and is now snapped to `next`
 * should tick: only when it lands on a snap it was not already on, so moving
 * along without a change stays silent.
 */
export function shouldTick(previous: SnapKind | null, next: SnapKind | null): next is SnapKind {
  return next !== null && next !== previous;
}

/** Plays the tick for a snap of this kind, unless it is turned off. */
export function playSnapTick(kind: SnapKind) {
  if (!enabled) return;
  const audio = audioContext();
  if (!audio) return;
  const now = audio.currentTime;
  const tone = audio.createOscillator();
  const level = audio.createGain();
  tone.type = "triangle";
  tone.frequency.setValueAtTime(TICK_PITCH[kind], now);
  // A fast rise and an exponential fall, so it clicks softly rather than pops.
  level.gain.setValueAtTime(0.0001, now);
  level.gain.exponentialRampToValueAtTime(TICK_GAIN, now + 0.002);
  level.gain.exponentialRampToValueAtTime(0.0001, now + TICK_LENGTH);
  tone.connect(level).connect(audio.destination);
  tone.start(now);
  tone.stop(now + TICK_LENGTH + 0.01);
  tone.onended = () => level.disconnect();
}

/** One shared context, made on first use: browsers allow it once the user has pressed something. */
function audioContext(): AudioContext | null {
  if (context) {
    if (context.state === "suspended") void context.resume();
    return context;
  }
  const Context =
    typeof window === "undefined"
      ? undefined
      : window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return null;
  try {
    context = new Context();
  } catch {
    return null;
  }
  return context;
}
