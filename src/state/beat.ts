import { create } from "zustand";

import { setMaster, stopPatternPreview } from "../lib/api";
import { defaultPattern, loadBeat, loadMode, saveBeat, saveMode, TRANSPARENT_MASTER } from "../lib/beat";
import type { AppMode, BeatSettings, Pattern } from "../types";
import { useSession } from "./session";

/**
 * The pattern dialog: a fresh pattern, or one the project keeps. `updating`
 * means committing changes that pattern and the tracks made from it; otherwise
 * committing adds a track and leaves the kept pattern as it is.
 */
export interface PatternEditor {
  pattern: Pattern;
  patternId: string | null;
  updating: boolean;
}

interface BeatState {
  /** Editor is the original app; beat adds the music tools. */
  mode: AppMode;
  beat: BeatSettings;
  patternEditor: PatternEditor | null;
  /** The beat generator, open on this vocal track. */
  beatGenClipId: number | null;
  /** A track just added in Beat mode, offered to the beat generator as a vocal. */
  vocalPrompt: number | null;
}

export const useBeat = create<BeatState>(() => ({
  mode: loadMode(),
  beat: loadBeat(),
  patternEditor: null,
  beatGenClipId: null,
  vocalPrompt: null,
}));

/** The beat settings in beat mode, and undefined in editor mode. Everything beat-specific keys off it. */
export function useBeatSettings(): BeatSettings | undefined {
  return useBeat((s) => (s.mode === "beat" ? s.beat : undefined));
}

function draftOpen(s: BeatState): boolean {
  return s.mode === "beat" && (s.patternEditor !== null || s.beatGenClipId !== null);
}

/** The pattern editor or beat generator holds work that isn't in the session yet. */
export function usePatternDraftOpen(): boolean {
  return useBeat(draftOpen);
}

/** `usePatternDraftOpen`, read once outside React. */
export function patternDraftOpen(): boolean {
  return draftOpen(useBeat.getState());
}

export function changeMode(next: AppMode) {
  saveMode(next);
  if (next === "editor") {
    useBeat.setState({ mode: next, patternEditor: null, beatGenClipId: null, vocalPrompt: null });
    void stopPatternPreview().catch(() => {});
  } else {
    useBeat.setState({ mode: next });
  }
}

export function changeBeat(changes: Partial<BeatSettings>) {
  const next = { ...useBeat.getState().beat, ...changes };
  saveBeat(next);
  useBeat.setState({ beat: next });
}

/** Offers a track just added in beat mode to the beat generator. */
export function offerAsVocal(clipId: number) {
  if (useBeat.getState().mode === "beat") useBeat.setState({ vocalPrompt: clipId });
}

export function openNewPattern() {
  const { bpm } = useBeat.getState().beat;
  useBeat.setState({ patternEditor: { pattern: defaultPattern(bpm), patternId: null, updating: false } });
}

/** Opens a pattern made elsewhere (a chopped loop, say) as a new one, in beat mode. */
export function openPattern(pattern: Pattern) {
  changeMode("beat");
  useBeat.setState({ patternEditor: { pattern, patternId: null, updating: false } });
}

/** Opens a kept pattern to place it again, or to start a new one from it. */
export function openSavedPattern(id: string) {
  const saved = useSession.getState().patterns.find((p) => p.id === id);
  if (saved) {
    useBeat.setState({ patternEditor: { pattern: saved.pattern, patternId: id, updating: false } });
  }
}

/** Opens the pattern a track was made from, to change it and the tracks made from it. */
export function openPatternFor(clipId: number) {
  const { tracks, patterns } = useSession.getState();
  const track = tracks.find((t) => t.clip.id === clipId);
  const saved = patterns.find((p) => p.id === track?.patternId);
  if (saved) {
    useBeat.setState({ patternEditor: { pattern: saved.pattern, patternId: saved.id, updating: true } });
  }
}

export function closePatternEditor() {
  useBeat.setState({ patternEditor: null });
}

/** Opens the beat generator with an audio track as the vocal. */
export function openBeatGenerator(clipId: number) {
  useBeat.setState({ vocalPrompt: null, beatGenClipId: clipId });
}

export function closeBeatGenerator() {
  useBeat.setState({ beatGenClipId: null });
}

export function dismissVocalPrompt() {
  useBeat.setState({ vocalPrompt: null });
}

/**
 * Keeps the engine's master bus in step with the mode. Editor mode always
 * hears the plain sum, exactly as before the bus existed. Returns a cleanup.
 */
export function syncMasterBus(): () => void {
  const publish = ({ mode, beat }: BeatState) => {
    const master = mode === "beat" ? { gain: beat.masterGain, limiter: beat.limiter } : TRANSPARENT_MASTER;
    setMaster(master).catch(() => {
      /* Not running inside Tauri. */
    });
  };
  publish(useBeat.getState());
  return useBeat.subscribe((state, prev) => {
    if (
      state.mode !== prev.mode ||
      state.beat.masterGain !== prev.beat.masterGain ||
      state.beat.limiter !== prev.beat.limiter
    ) {
      publish(state);
    }
  });
}
