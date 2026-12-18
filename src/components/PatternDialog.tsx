import { useCallback, useEffect, useRef, useState } from "react";

import {
  pickAudioFiles,
  previewPattern,
  stopPatternPreview,
  stopRecordingAsSample,
} from "../lib/api";
import {
  clampBpm,
  formatLength,
  longestPlayingBars,
  longestRowBars,
  MAX_BPM,
  MIN_BPM,
  isChop,
  rowNoteName,
  sliceCount,
  unchopped,
  noteRange,
  parseLength,
  resizeRow,
  ROW_BAR_OPTIONS,
  rowBars,
  rowIsTuned,
  BEATS_PER_BAR,
  changeDivision,
  DIVISIONS,
  stepsPerBar,
  stepsPerBeat,
  stepNote,
  synthRow,
  transposeRow,
  VOICE_GROUPS,
  voiceInfo,
} from "../lib/beat";
import { presetOf, SYNTH_PRESETS, synthPreset } from "../lib/synthPatch";
import { accentBeats, flatten, humanize, quantizeVelocity, velocityAt, withVelocity } from "../lib/velocity";
import { canSlide, hasNoteBefore, slideAt, slideChanges, withSlide } from "../lib/slides";
import { moveItem, useReorder } from "../lib/useReorder";
import type { Pattern, PatternRow, RecordedSample, StepDivision, SynthVoice } from "../types";
import { RecordingDialog } from "./RecordingDialog";
import { ChordTool } from "./ChordTool";
import { LengthStrip } from "./LengthStrip";
import { MAX_PATTERN_BARS } from "../lib/sections";
import { SynthPatchEditor } from "./SynthPatchEditor";

interface Props {
  initial: Pattern;
  /**
   * The session tempo, offered as a one-click choice. The pattern renders at
   * its own tempo, which starts as `initial.bpm`.
   */
  bpm: number;
  title: string;
  /** Whether committing adds a new track or replaces the one being edited. */
  isUpdate: boolean;
  /** Shown above the footer, e.g. that updating drops audio edits. */
  note?: string;
  onCommit: (pattern: Pattern) => Promise<void>;
  onClose: () => void;
}

const MAX_ROWS = 12;
const MAX_BARS = MAX_PATTERN_BARS;
/** How long edits settle before the preview loop is re-rendered. */
const PREVIEW_DEBOUNCE_MS = 120;

const SAMPLE_OPTION = "__sample__";
/** Sound menu values for the EDM synth: a preset's id after this, or "custom". */
const ANALOG_PREFIX = "analog:";
const ANALOG_CUSTOM = `${ANALOG_PREFIX}custom`;
const RECORD_OPTION = "__record__";
/** Where a take goes when it isn't replacing an existing row's sound. */
const NEW_ROW = "__new__";

function balanceLabel(pan: number): string {
  if (pan === 0) return "Balance: centre";
  return `Balance: ${Math.round(Math.abs(pan) * 100)}% ${pan < 0 ? "left" : "right"}`;
}

export function PatternDialog({ initial, bpm, title, isUpdate, note, onCommit, onClose }: Props) {
  const [pattern, setPattern] = useState<Pattern>(initial);
  const [previewing, setPreviewing] = useState(false);
  // What is typed into the length field, until it is committed.
  const [barsDraft, setBarsDraft] = useState<string | null>(null);
  // What is typed into the tempo field, until it is committed.
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The row a take is being recorded for, or NEW_ROW.
  const [recordFor, setRecordFor] = useState<string | null>(null);
  // The synth row whose settings are open under it.
  const [synthOpen, setSynthOpen] = useState<string | null>(null);
  // What a press on a step does: light it, set how hard it is hit, or mark it to slide.
  const [editing, setEditing] = useState<"steps" | "velocity" | "slide">("steps");
  // While a drag marks slides, the row it started on and whether it turns them on.
  const slidePaint = useRef<{ row: string; on: boolean } | null>(null);
  // While a drag sets velocities, the row it started on.
  const velocityRow = useRef<string | null>(null);
  // Whether the chord and arpeggio panel is open.
  const [chordsOpen, setChordsOpen] = useState(false);
  // What a change of step size did to a row's steps, until the next change.
  const [gridNote, setGridNote] = useState<string | null>(null);

  // While a drag paints across steps, every cell it enters takes this value.
  const paint = useRef<boolean | null>(null);
  // Only a press that starts on the backdrop closes the dialog; a paint drag
  // that happens to end there must not.
  const pressedBackdrop = useRef(false);

  useEffect(() => {
    const stop = () => {
      paint.current = null;
      velocityRow.current = null;
      slidePaint.current = null;
    };
    window.addEventListener("pointerup", stop);
    return () => window.removeEventListener("pointerup", stop);
  }, []);

  // Keep the preview loop in step with every edit, without restarting it.
  useEffect(() => {
    if (!previewing) return;
    const timer = window.setTimeout(() => {
      previewPattern(pattern)
        .then(() => setError(null))
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    }, PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [pattern, previewing]);

  // Whatever happens, leaving the dialog silences the preview.
  useEffect(() => () => void stopPatternPreview().catch(() => {}), []);

  const togglePreview = useCallback(() => {
    if (previewing) void stopPatternPreview().catch(() => {});
    setPreviewing((on) => !on);
  }, [previewing]);

  const updateRow = useCallback((id: string, changes: Partial<PatternRow>) => {
    setPattern((current) => ({
      ...current,
      rows: current.rows.map((row) => (row.id === id ? { ...row, ...changes } : row)),
    }));
  }, []);

  /**
   * Turns a step on or off. On a tuned row, a step turned on takes the row's
   * note (the "brush"), so picking a note and painting writes a melody.
   */
  const setStep = useCallback((id: string, index: number, value: boolean) => {
    setPattern((current) => ({
      ...current,
      rows: current.rows.map((row) => {
        if (row.id !== id) return row;
        const tuned = rowIsTuned(row);
        const note = value && tuned ? row.note : null;
        const sameNote = !tuned || (row.stepNotes?.[index] ?? null) === note;
        if (row.steps[index] === value && sameNote) return row;
        const steps = [...row.steps];
        steps[index] = value;
        // A step lit afresh starts at full strength and plays its own note; one
        // turned off forgets its slide.
        const fresh = {
          ...(value && !row.steps[index] && row.velocities ? withVelocity(row, index, null) : {}),
          ...(row.steps[index] !== value && slideAt(row, index) ? withSlide(row, index, false) : {}),
        };
        if (!tuned) return { ...row, steps, ...fresh };
        const stepNotes = row.steps.map((_, i) => row.stepNotes?.[i] ?? null);
        stepNotes[index] = note;
        return { ...row, steps, stepNotes, ...fresh };
      }),
    }));
  }, []);

  /** Sets how hard a step is hit, lighting it if it was off. */
  const setVelocity = useCallback((id: string, index: number, value: number) => {
    setPattern((current) => ({
      ...current,
      rows: current.rows.map((row) => {
        if (row.id !== id) return row;
        const v = quantizeVelocity(value);
        if (row.steps[index] && velocityAt(row, index) === v) return row;
        const steps = row.steps[index] ? row.steps : row.steps.map((on, i) => on || i === index);
        const lit = { ...row, steps };
        const notes =
          !row.steps[index] && rowIsTuned(row)
            ? (() => {
                const stepNotes = row.steps.map((_, i) => row.stepNotes?.[i] ?? null);
                stepNotes[index] = row.note;
                return { stepNotes };
              })()
            : {};
        return { ...lit, ...notes, ...withVelocity(lit, index, v) };
      }),
    }));
  }, []);

  /** Marks a step to slide in from the note before, lighting it if it was off. */
  const setSlide = useCallback((id: string, index: number, on: boolean) => {
    setPattern((current) => ({
      ...current,
      rows: current.rows.map((row) => {
        if (row.id !== id || !canSlide(row)) return row;
        if (slideAt(row, index) === on && (row.steps[index] || !on)) return row;
        if (row.steps[index] || !on) return { ...row, ...withSlide(row, index, on) };
        const steps = row.steps.map((lit, i) => lit || i === index);
        const stepNotes = row.steps.map((_, i) => row.stepNotes?.[i] ?? null);
        stepNotes[index] = row.note;
        const lit = { ...row, steps, stepNotes };
        return { ...lit, ...withSlide(lit, index, true) };
      }),
    }));
  }, []);

  /** A velocity from where the pointer is on a step: top is full, bottom is soft. */
  const velocityFromPointer = (event: React.PointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return 1 - (event.clientY - rect.top) / Math.max(rect.height, 1);
  };

  /** Applies a velocity tool to every row. */
  const shapeVelocities = (tool: (row: PatternRow) => Partial<PatternRow>) =>
    setPattern((current) => ({ ...current, rows: current.rows.map((row) => ({ ...row, ...tool(row) })) }));

  /** Moves one step's note by `semitones`, within the row's range. */
  const nudgeStep = useCallback((id: string, index: number, semitones: number) => {
    setPattern((current) => ({
      ...current,
      rows: current.rows.map((row) => {
        if (row.id !== id || !row.steps[index] || !rowIsTuned(row)) return row;
        const [low, high] = noteRange(row);
        const note = Math.min(high, Math.max(low, stepNote(row, index) + semitones));
        const stepNotes = row.steps.map((_, i) => row.stepNotes?.[i] ?? null);
        stepNotes[index] = note;
        return { ...row, stepNotes };
      }),
    }));
  }, []);

  // The wheel nudges a step's note. React's wheel handler is passive, so this
  // listens natively to stop the grid scrolling at the same time.
  const grid = useRef<HTMLDivElement>(null);
  const reorder = useReorder(grid, pattern.rows.length, (from, slot) =>
    setPattern((current) => ({ ...current, rows: moveItem(current.rows, from, slot) })),
  );
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const step = (event.target as HTMLElement).closest<HTMLElement>("[data-nudge]");
      if (!step || event.deltaY === 0) return;
      event.preventDefault();
      nudgeStep(step.dataset.row!, Number(step.dataset.step), event.deltaY < 0 ? 1 : -1);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [nudgeStep]);

  /** Silences the preview, so it isn't picked up by the microphone. */
  const openRecorder = (target: string) => {
    void stopPatternPreview().catch(() => {});
    setPreviewing(false);
    setRecordFor(target);
  };

  /** Ends the take, and gives it to the row it was for or to a new one. */
  const finishRecording = async () => {
    const sample: RecordedSample = await stopRecordingAsSample();
    const sound = { kind: "sample" as const, ...sample };
    const row = pattern.rows.find((r) => r.id === recordFor);
    if (row) {
      updateRow(row.id, { sound, ...transposeRow(unchopped(row), 60 - unchopped(row).note), choke: false });
    } else {
      setPattern((current) => ({
        ...current,
        rows: [...current.rows, { ...synthRow("piano"), sound, note: 60, choke: false, gain: 0.9 }],
      }));
    }
  };

  const changeSound = async (row: PatternRow, value: string) => {
    if (value === RECORD_OPTION) {
      openRecorder(row.id);
      return;
    }
    if (value === SAMPLE_OPTION) {
      try {
        const [path] = await pickAudioFiles();
        if (!path) return;
        const name = path.split(/[\\/]/).pop() ?? path;
        updateRow(row.id, {
          sound: { kind: "sample", path, name },
          ...transposeRow(unchopped(row), 60 - unchopped(row).note),
          choke: false,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (value.startsWith(ANALOG_PREFIX)) {
      const preset = synthPreset(value.slice(ANALOG_PREFIX.length));
      if (!preset) return;
      updateRow(row.id, {
        sound: { kind: "analog", patch: preset.patch },
        ...transposeRow(unchopped(row), preset.note - unchopped(row).note),
        choke: preset.choke,
        gain: preset.gain,
      });
      setSynthOpen(row.id);
      return;
    }
    const info = voiceInfo(value as SynthVoice);
    updateRow(row.id, {
      sound: { kind: "synth", voice: info.voice },
      // Shift the whole row, so a melody keeps its shape in the new register.
      ...transposeRow(unchopped(row), info.note - unchopped(row).note),
      choke: info.choke,
      gain: info.gain,
    });
  };

  /**
   * Sets how many bars a row runs before it loops. New bars start as copies,
   * ready to change, and the pattern grows if it is too short to hear them.
   */
  const setRowBars = (id: string, bars: number) =>
    setPattern((current) => ({
      ...current,
      // A length with gaps is left as it was set.
      bars: current.sections?.length ? current.bars : Math.max(current.bars, bars),
      rows: current.rows.map((row) => (row.id === id ? { ...row, ...resizeRow(row, bars) } : row)),
    }));

  /** Puts a row on another grid, saying if any steps had to move or merge. */
  const setRowDivision = (id: string, division: StepDivision) => {
    const row = pattern.rows.find((r) => r.id === id);
    if (!row || (row.division ?? "sixteenth") === division) return;
    const { changes, moved, dropped } = changeDivision(row, division);
    setPattern((current) => ({
      ...current,
      rows: current.rows.map((r) => (r.id === id ? { ...r, ...changes } : r)),
    }));
    const label = DIVISIONS.find((d) => d.id === division)?.label ?? division;
    setGridNote(
      moved === 0
        ? null
        : `${moved} ${moved === 1 ? "step" : "steps"} moved to the nearest ${label} step${
            dropped > 0 ? `; ${dropped} landed on a step already lit and ${dropped === 1 ? "was" : "were"} merged` : ""
          }.`,
    );
  };

  const longestRow = longestRowBars(pattern);
  const longestPlaying = longestPlayingBars(pattern);

  const addRow = () =>
    setPattern((current) => ({ ...current, rows: [...current.rows, synthRow("piano")] }));

  /** Adds the chord tool's rows, growing the pattern to hear all of them. */
  const addChordRows = (rows: PatternRow[], rowsBars: number) =>
    setPattern((current) => ({
      ...current,
      bars: current.sections?.length ? current.bars : Math.min(MAX_BARS, Math.max(current.bars, rowsBars)),
      rows: [...current.rows, ...rows].slice(0, MAX_ROWS),
    }));

  const removeRow = (id: string) =>
    setPattern((current) => ({ ...current, rows: current.rows.filter((row) => row.id !== id) }));

  const clearAll = () =>
    setPattern((current) => ({
      ...current,
      rows: current.rows.map((row) => ({
        ...row,
        steps: row.steps.map(() => false),
        stepNotes: undefined,
        slides: undefined,
      })),
    }));

  const commitBpm = () => {
    if (bpmDraft === null) return;
    const value = Number(bpmDraft);
    if (bpmDraft.trim() !== "" && Number.isFinite(value)) {
      setPattern((current) => ({ ...current, bpm: clampBpm(value) }));
    }
    setBpmDraft(null);
  };

  const hasHits = pattern.rows.some((row) => !row.muted && row.steps.some(Boolean));

  const commit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onCommit(pattern);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div
      className="modal__backdrop"
      onPointerDown={(event) => (pressedBackdrop.current = event.target === event.currentTarget)}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="modal__content pattern"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-label="Pattern editor"
      >
        <div className="modal__header">
          <h2>{title}</h2>
          <button className="modal__close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="pattern__controls">
          <button
            type="button"
            className={`btn btn--small${previewing ? " btn--primary" : ""}`}
            onClick={togglePreview}
            aria-pressed={previewing}
          >
            {previewing ? "■ Stop" : "▶ Preview loop"}
          </button>

          <label className="pattern__field">
            Tempo
            <input
              type="number"
              className="pattern__bpm"
              min={MIN_BPM}
              max={MAX_BPM}
              step={1}
              value={bpmDraft ?? String(pattern.bpm)}
              onChange={(event) => setBpmDraft(event.target.value)}
              onBlur={commitBpm}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") setBpmDraft(null);
              }}
              title={`${MIN_BPM} to ${MAX_BPM} BPM`}
              aria-label="Pattern tempo in beats per minute"
            />
            BPM
          </label>
          {pattern.bpm !== bpm && (
            <button
              type="button"
              className="btn btn--small pattern__match"
              onClick={() => setPattern((current) => ({ ...current, bpm }))}
              title="This pattern's beats won't line up with the session grid at a different tempo"
            >
              Use session {bpm} BPM
            </button>
          )}

          <label className="pattern__field">
            Length
            <input
              type="text"
              inputMode="text"
              spellCheck={false}
              className={`pattern__bars${barsDraft !== null && !parseLength(barsDraft) ? " pattern__bars--invalid" : ""}`}
              value={barsDraft ?? formatLength(pattern)}
              onChange={(event) => {
                setBarsDraft(event.target.value);
                const length = parseLength(event.target.value);
                if (length && length.bars <= MAX_BARS) {
                  setPattern((current) => ({ ...current, bars: length.bars, sections: length.sections }));
                }
              }}
              onBlur={() => {
                // A plain number past the limit means as long as it goes;
                // anything else unusable is dropped.
                const length = barsDraft === null ? null : parseLength(barsDraft);
                if (length && !length.sections && length.bars > MAX_BARS) {
                  setPattern((current) => ({ ...current, bars: MAX_BARS, sections: undefined }));
                }
                setBarsDraft(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              title={`1 to ${MAX_BARS} bars. A bar is 4 beats. Shape it in the strip below, or type gaps of silence with +, e.g. 2+3gap+3 plays 2 bars, rests 3, then plays 3 from the top.`}
              aria-label="Pattern length in bars"
            />
            {pattern.sections?.length
              ? `= ${pattern.bars} bars`
              : pattern.bars === 1
                ? "bar"
                : "bars"}
          </label>

          <label className="pattern__field pattern__swing">
            Swing {Math.round(pattern.swing * 100)}%
            <input
              type="range"
              min={0}
              max={0.6}
              step={0.01}
              value={pattern.swing}
              onChange={(event) =>
                setPattern((current) => ({ ...current, swing: Number(event.target.value) }))
              }
            />
          </label>

          <button type="button" className="btn btn--small" onClick={clearAll}>
            Clear
          </button>

          <button
            type="button"
            className={`btn btn--small${chordsOpen ? " pattern__mode--on" : ""}`}
            onClick={() => setChordsOpen((open) => !open)}
            aria-pressed={chordsOpen}
            title="Write a chord progression or an arpeggio into the pattern"
          >
            ♫ Chords
          </button>

          <div className="pattern__mode" role="radiogroup" aria-label="What a click on a step does">
            <button
              type="button"
              className={`btn btn--small${editing === "steps" ? " pattern__mode--on" : ""}`}
              onClick={() => setEditing("steps")}
              aria-pressed={editing === "steps"}
              title="Click steps to turn them on and off"
            >
              Steps
            </button>
            <button
              type="button"
              className={`btn btn--small${editing === "velocity" ? " pattern__mode--on" : ""}`}
              onClick={() => setEditing("velocity")}
              aria-pressed={editing === "velocity"}
              title="Click or drag up and down on a step to set how hard it is hit: accents and ghost notes"
            >
              Velocity
            </button>
            <button
              type="button"
              className={`btn btn--small${editing === "slide" ? " pattern__mode--on" : ""}`}
              onClick={() => setEditing("slide")}
              aria-pressed={editing === "slide"}
              title="Click steps on synth (EDM) rows to slide into them from the note before: the note is held and bends to the new pitch, like a 303 acid line"
            >
              Slide
            </button>
          </div>
          {editing === "slide" && (
            <>
              <button
                type="button"
                className="btn btn--small"
                onClick={() => shapeVelocities((row) => (canSlide(row) ? slideChanges(row) : {}))}
                title="On every synth row, slide wherever the note changes from one lit step to the next"
              >
                Slide note changes
              </button>
              <button
                type="button"
                className="btn btn--small"
                onClick={() => shapeVelocities(() => ({ slides: undefined }))}
                title="Every step plays its own note again"
              >
                Clear slides
              </button>
            </>
          )}
          {editing === "velocity" && (
            <>
              <button
                type="button"
                className="btn btn--small"
                onClick={() => shapeVelocities((row) => accentBeats(row))}
                title="Steps on the beat at full strength, the ones between softer"
              >
                Accent beats
              </button>
              <button
                type="button"
                className="btn btn--small"
                onClick={() => shapeVelocities((row) => humanize(row))}
                title="Vary every hit a little, as a player would"
              >
                Humanize
              </button>
              <button
                type="button"
                className="btn btn--small"
                onClick={() => shapeVelocities(() => flatten())}
                title="Every step back to full strength"
              >
                Reset
              </button>
            </>
          )}
        </div>

        <LengthStrip
          pattern={pattern}
          maxBars={MAX_BARS}
          playBars={longestRow}
          onChange={(length) => {
            setBarsDraft(null);
            setPattern((current) => ({ ...current, bars: length.bars, sections: length.sections }));
          }}
        />

        {longestPlaying < longestRow &&
          (pattern.sections?.length ? (
            <p className="pattern__warning">
              A row is {longestRow} bars long but the longest stretch between gaps is {longestPlaying}, so its
              last bars are never heard.
            </p>
          ) : (
            <p className="pattern__warning">
              A row is {longestRow} bars long but the pattern is {pattern.bars}, so its last bars are cut.{" "}
              <button
                type="button"
                className="btn btn--small"
                onClick={() => setPattern((current) => ({ ...current, bars: longestRow }))}
              >
                Make it {longestRow} bars
              </button>
            </p>
          ))}
        {error && <p className="modal__error pattern__error">{error}</p>}

        {chordsOpen && (
          <ChordTool
            room={MAX_ROWS - pattern.rows.length}
            onAdd={addChordRows}
            onClose={() => setChordsOpen(false)}
          />
        )}

        <div className="pattern__grid-scroll">
          <div className="pattern__grid" ref={grid}>
            {pattern.rows.map((row, rowIndex) => (
              <div
                key={row.id}
                className={`pattern__row${row.muted ? " pattern__row--muted" : ""}${
                  synthOpen === row.id && row.sound.kind === "analog" ? " pattern__row--synth" : ""
                }${reorder.itemClass(rowIndex)}`}
              >
                <div className="pattern__row-head">
                  <button
                    type="button"
                    className="drag-handle"
                    title="Drag to rearrange, or use ↑/↓"
                    aria-label={`Move row ${rowIndex + 1}`}
                    {...reorder.handleProps(rowIndex)}
                  >
                    ⠿
                  </button>
                  <select
                    className="pattern__sound"
                    value={
                      row.sound.kind === "synth"
                        ? row.sound.voice
                        : row.sound.kind === "analog"
                          ? `${ANALOG_PREFIX}${presetOf(row.sound.patch)?.id ?? "custom"}`
                          : SAMPLE_OPTION
                    }
                    onChange={(event) => void changeSound(row, event.target.value)}
                    title={row.sound.kind === "sample" ? row.sound.path : undefined}
                    aria-label="Sound"
                  >
                    <optgroup label="Synth (EDM)">
                      {SYNTH_PRESETS.map((preset) => (
                        <option key={preset.id} value={`${ANALOG_PREFIX}${preset.id}`}>
                          {preset.label}
                        </option>
                      ))}
                      {row.sound.kind === "analog" && !presetOf(row.sound.patch) && (
                        <option value={ANALOG_CUSTOM}>Synth (custom)</option>
                      )}
                    </optgroup>
                    {VOICE_GROUPS.map(({ group, voices }) => (
                      <optgroup key={group} label={group}>
                        {voices.map((info) => (
                          <option key={info.voice} value={info.voice}>
                            {info.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    <option value={SAMPLE_OPTION}>
                      {row.sound.kind === "sample"
                        ? isChop(row)
                          ? `Chop: ${row.sound.name} (${sliceCount(row)} slices)`
                          : `File: ${row.sound.name}`
                        : "Load sample…"}
                    </option>
                    <option value={RECORD_OPTION}>Record sound…</option>
                  </select>

                  {rowIsTuned(row) ? (
                    <select
                      className="pattern__note"
                      value={row.note}
                      onChange={(event) => updateRow(row.id, { note: Number(event.target.value) })}
                      title={
                        isChop(row)
                          ? "Slice for new steps"
                          : row.sound.kind === "sample"
                          ? "Note for new steps (C4 plays the sample as recorded)"
                          : "Note for new steps"
                      }
                      aria-label="Note"
                    >
                      {noteOptions(row).map((note) => (
                        <option key={note} value={note}>
                          {rowNoteName(row, note)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="pattern__note pattern__note--empty" />
                  )}

                  <select
                    className="pattern__length"
                    value={rowBars(row)}
                    onChange={(event) => setRowBars(row.id, Number(event.target.value))}
                    title="How many bars this row plays before it repeats. Longer rows start as copies of what is there, so change the notes in the new bars."
                    aria-label="Row length"
                  >
                    {lengthOptions(row).map((bars) => (
                      <option key={bars} value={bars}>
                        {bars} {bars === 1 ? "bar" : "bars"}
                      </option>
                    ))}
                  </select>

                  <select
                    className="pattern__division"
                    value={row.division ?? "sixteenth"}
                    onChange={(event) => setRowDivision(row.id, event.target.value as StepDivision)}
                    title={`Step size: ${DIVISIONS.find((d) => d.id === (row.division ?? "sixteenth"))?.title}. Changing it moves each step to the nearest one on the new grid.`}
                    aria-label="Step size"
                  >
                    {DIVISIONS.map((d) => (
                      <option key={d.id} value={d.id} title={d.title}>
                        {d.label}
                      </option>
                    ))}
                  </select>

                  <input
                    type="range"
                    className="pattern__gain"
                    min={0}
                    max={1.5}
                    step={0.01}
                    value={row.gain}
                    onChange={(event) => updateRow(row.id, { gain: Number(event.target.value) })}
                    title={`Volume ${Math.round(row.gain * 100)}%`}
                    aria-label="Row volume"
                  />

                  <span className="pattern__pan" title={`${balanceLabel(row.pan ?? 0)} — double-click to centre`}>
                    L
                    <input
                      type="range"
                      min={-1}
                      max={1}
                      step={0.05}
                      value={row.pan ?? 0}
                      onChange={(event) => updateRow(row.id, { pan: Number(event.target.value) })}
                      onDoubleClick={() => updateRow(row.id, { pan: 0 })}
                      aria-label="Left/right balance"
                      aria-valuetext={balanceLabel(row.pan ?? 0)}
                    />
                    R
                  </span>

                  <button
                    type="button"
                    className={`toggle${row.choke ? " toggle--on toggle--choke" : ""}`}
                    onClick={() => updateRow(row.id, { choke: !row.choke })}
                    title="Choke: each hit cuts off the last (good for 808s and open hats)"
                    aria-pressed={row.choke}
                  >
                    C
                  </button>
                  <button
                    type="button"
                    className={`toggle${row.muted ? " toggle--on toggle--mute" : ""}`}
                    onClick={() => updateRow(row.id, { muted: !row.muted })}
                    title="Mute this row"
                    aria-pressed={row.muted}
                  >
                    M
                  </button>
                  {row.sound.kind === "analog" ? (
                    <button
                      type="button"
                      className={`toggle${synthOpen === row.id ? " toggle--on" : ""}`}
                      onClick={() => setSynthOpen((open) => (open === row.id ? null : row.id))}
                      title="Shape this synth: wave, voices, filter and envelope"
                      aria-pressed={synthOpen === row.id}
                      aria-label="Synth settings"
                    >
                      ⚙
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="track__icon pattern__remove"
                    onClick={() => removeRow(row.id)}
                    title="Remove row"
                    aria-label="Remove row"
                  >
                    ×
                  </button>
                </div>

                <div
                  className={`pattern__steps${editing === "slide" && !canSlide(row) ? " pattern__steps--inert" : ""}`}
                  title={editing === "slide" && !canSlide(row) ? "Only synth (EDM) rows can slide" : undefined}
                >
                  {bars(row).map((bar) => (
                    <div key={bar} className="pattern__bar">
                      {longestRow > 1 && (
                        <span className="pattern__bar-label" title={rowBars(row) > 1 ? `Bar ${bar + 1}` : undefined}>
                          {rowBars(row) > 1 ? bar + 1 : ""}
                        </span>
                      )}
                      {beatsOf(row, bar).map(({ beat, from, to }) => (
                        <div
                          key={beat}
                          className={`pattern__beat${stepsPerBeat(row) > 4 ? " pattern__beat--dense" : ""}`}
                        >
                          {row.steps.slice(from, to).map((on, k) => {
                            const index = from + k;
                            const offset = index - bar * stepsPerBar(row);
                            const tuned = rowIsTuned(row);
                            const note = stepNote(row, index);
                            const melodic = on && tuned;
                            const slid = on && canSlide(row) && slideAt(row, index);
                            return (
                              <button
                                key={index}
                                type="button"
                                className={`pattern__step${on ? " pattern__step--on" : ""}${
                                  k === 0 ? " pattern__step--beat" : ""
                                }${editing === "velocity" ? " pattern__step--velocity" : ""}${
                                  slid ? " pattern__step--slide" : ""
                                }`}
                                style={
                                  on
                                    ? ({ ["--velocity" as string]: velocityAt(row, index) } as React.CSSProperties)
                                    : undefined
                                }
                                data-nudge={melodic ? "" : undefined}
                                data-row={row.id}
                                data-step={index}
                                onPointerDown={(event) => {
                                  event.preventDefault();
                                  // Touch pointers capture themselves; release so the
                                  // drag can paint the neighbouring steps.
                                  event.currentTarget.releasePointerCapture?.(event.pointerId);
                                  if (editing === "velocity") {
                                    velocityRow.current = row.id;
                                    setVelocity(row.id, index, velocityFromPointer(event));
                                    return;
                                  }
                                  if (editing === "slide") {
                                    if (!canSlide(row)) return;
                                    const turnOn = !slid;
                                    slidePaint.current = { row: row.id, on: turnOn };
                                    setSlide(row.id, index, turnOn);
                                    return;
                                  }
                                  // A lit step on another note takes the brush note
                                  // instead of switching off.
                                  const value = melodic && note !== row.note ? true : !on;
                                  paint.current = value;
                                  setStep(row.id, index, value);
                                }}
                                onPointerEnter={() => {
                                  if (paint.current !== null) setStep(row.id, index, paint.current);
                                  // A slide drag marks lit steps on its own row.
                                  if (slidePaint.current?.row === row.id && on) {
                                    setSlide(row.id, index, slidePaint.current.on);
                                  }
                                }}
                                onPointerMove={(event) => {
                                  // A velocity drag sets each lit step it crosses on its own row.
                                  if (velocityRow.current !== row.id || !on) return;
                                  setVelocity(row.id, index, velocityFromPointer(event));
                                }}
                                onKeyDown={(event) => {
                                  if (!melodic) return;
                                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                                    event.preventDefault();
                                    nudgeStep(row.id, index, event.key === "ArrowUp" ? 1 : -1);
                                  }
                                }}
                                title={
                                  editing === "velocity" && on
                                    ? `Velocity ${Math.round(velocityAt(row, index) * 100)}% · drag up or down`
                                    : slid
                                      ? `Slides in${hasNoteBefore(row, index) ? "" : " from the row's last note as it loops round (the very first time, it just plays)"} · ${rowNoteName(row, note)}`
                                      : melodic
                                      ? `${rowNoteName(row, note)} · scroll or ↑/↓ to change`
                                      : undefined
                                }
                                aria-label={`${rowBars(row) > 1 ? `Bar ${bar + 1}, step ${offset + 1}` : `Step ${index + 1}`}${
                                  melodic ? `, ${rowNoteName(row, note)}` : ""
                                }${slid ? ", slides in" : ""}`}
                                aria-pressed={on}
                              >
                                {melodic && stepsPerBeat(row) <= 4 ? rowNoteName(row, note) : null}
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
                {synthOpen === row.id && row.sound.kind === "analog" && (
                  <SynthPatchEditor
                    patch={row.sound.patch}
                    onChange={(patch) => updateRow(row.id, { sound: { kind: "analog", patch } })}
                  />
                )}
              </div>
            ))}
          </div>
        </div>

        {note && <p className="pattern__note-text">{note}</p>}
        {gridNote && <p className="pattern__note-text">{gridNote}</p>}

        <div className="pattern__footer">
          <button
            type="button"
            className="btn btn--small"
            onClick={addRow}
            disabled={pattern.rows.length >= MAX_ROWS}
          >
            + Row
          </button>
          <button
            type="button"
            className="btn btn--small"
            onClick={() => openRecorder(NEW_ROW)}
            disabled={pattern.rows.length >= MAX_ROWS}
          >
            ● Record sound
          </button>
          <span className="pattern__hint">
            Click or drag across steps · on instruments, pick a note then paint; scroll a step to
            change its note · each row picks its step size (1/16, 1/32 or triplets) · set a row to 2–8 bars to change the tune
            each bar while the beat repeats
          </span>
          <div className="pattern__footer-actions">
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void commit()}
              disabled={busy || !hasHits}
            >
              {busy ? "Rendering…" : isUpdate ? "Update track" : "Add to session"}
            </button>
          </div>
        </div>
      </div>

      {recordFor !== null && (
        <RecordingDialog
          title="Record a sound"
          hint="Make the sound once, then stop. The silence around it is trimmed, and each lit step plays it."
          onStop={finishRecording}
          onClose={() => setRecordFor(null)}
        />
      )}
    </div>
  );
}

/** The beats of one bar of a row, as ranges of its steps. */
function beatsOf(row: PatternRow, bar: number): { beat: number; from: number; to: number }[] {
  const perBeat = stepsPerBeat(row);
  const start = bar * stepsPerBar(row);
  return Array.from({ length: BEATS_PER_BAR }, (_, beat) => ({
    beat,
    from: start + beat * perBeat,
    to: start + (beat + 1) * perBeat,
  }));
}

/** Each bar of the row, one line of steps apiece. */
function bars(row: PatternRow): number[] {
  return Array.from({ length: rowBars(row) }, (_, bar) => bar);
}

/** The lengths offered, keeping one set elsewhere selectable. */
function lengthOptions(row: PatternRow): number[] {
  const current = rowBars(row);
  const options: number[] = [...ROW_BAR_OPTIONS];
  return options.includes(current) ? options : [...options, current].sort((a, b) => a - b);
}

function noteOptions(row: PatternRow): number[] {
  const [low, high] = noteRange(row);
  const notes: number[] = [];
  for (let note = low; note <= high; note++) notes.push(note);
  // Keep a note set elsewhere (an older pattern, say) selectable.
  if (!notes.includes(row.note)) notes.push(row.note);
  return notes.sort((a, b) => a - b);
}
