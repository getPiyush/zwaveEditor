import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { barSeconds, beatSeconds, gridSeconds, snapTime } from "../lib/beat";
import { AUTOMATION_PARAMS, automatedParams, withLane } from "../lib/automation";
import { sectionColor } from "../lib/markers";
import { formatGap, formatShift, gapBefore, gapNeighbours, parseGap, shiftGroup, snapMove, type Span } from "../lib/clipSnap";
import { playSnapTick, shouldTick } from "../lib/snapTick";
import { formatTime } from "../lib/format";
import { SHARED_SETTINGS, laneFocus, laneIds, memberAt, moveLane, packLanes } from "../lib/lanes";
import { usePlayhead, type Playhead } from "../lib/playhead";
import { useReorder } from "../lib/useReorder";
import {
  niceTickInterval,
  panView,
  prepareCanvas,
  secondsPerPixel,
  timeToX,
  trackColors,
  WAVE_COLORS,
  xToTime,
  zoomView,
} from "../lib/waveform";
import type { AutomationParam, BeatSettings, Marker, SavedPattern, Selection, Track, TuneDrop, ViewRange } from "../types";
import { ClipSections } from "./ClipSections";
import type { PatternLength } from "./SectionBlocks";
import type { LoopRegion } from "../lib/loop";
import { AutomationLane } from "./AutomationLane";
import { LoopRow } from "./LoopRow";
import { MarkerRow } from "./MarkerRow";
import { TrackHeader } from "./TrackHeader";
import { TrackWaveform } from "./TrackWaveform";

/** Default width of the track-header column. Shared with the CSS through a variable. */
const GUTTER = 228;
/** The range the header column can be dragged to while expanded. */
const MIN_GUTTER = 170;
const MAX_GUTTER = 520;
/** Width of the header column when it is collapsed to a narrow strip. */
const COLLAPSED_GUTTER = 40;
/** Dragging the edge narrower than this collapses the column, as in VS Code. */
const COLLAPSE_SNAP = 110;
const COLLAPSED_KEY = "timeline.headersCollapsed";
const WIDTH_KEY = "timeline.headerWidth";

function clampGutter(width: number): number {
  return Math.round(Math.min(Math.max(width, MIN_GUTTER), MAX_GUTTER));
}

function loadSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Storage unavailable; the choice just is not remembered. */
  }
}

function loadCollapsed(): boolean {
  return loadSetting(COLLAPSED_KEY) === "1";
}

function loadHeaderWidth(): number {
  const stored = Number(loadSetting(WIDTH_KEY));
  return Number.isFinite(stored) && stored > 0 ? clampGutter(stored) : GUTTER;
}
const RULER_HEIGHT = 26;
/** Height of the row of section markers above the ruler. */
const MARKER_ROW_HEIGHT = 20;
const LOOP_ROW_HEIGHT = 14;
const TRACK_HEIGHT = 104;
/** Height of a track's automation lane, when it is shown. */
const LANE_HEIGHT = 72;

interface Props {
  tracks: Track[];
  view: ViewRange;
  duration: number;
  playhead: Playhead;
  onViewChange: (view: ViewRange) => void;
  onSeek: (seconds: number) => void;
  onTrackChange: (clipId: number, changes: Partial<Track>) => void;
  /** The same settings on every copy of a beat that shares a row. */
  onTracksChange: (clipIds: number[], changes: Partial<Track>) => void;
  onTrackRemove: (clipId: number) => void;
  onTrackRename: (clipId: number, name: string) => void;
  onHoverTimeChange: (seconds: number | null) => void;
  selection: Selection | null;
  onSelectionChange: (selection: Selection | null) => void;
  /** The track paste lands on when nothing is selected. */
  activeClipId: number | null;
  onActiveTrackChange: (clipId: number) => void;
  /** Where a tune being dragged in from the quick-tunes panel would land. */
  tuneDrop: TuneDrop | null;
  /** Beat mode only: draws the bar grid and snaps edits to it. */
  beat?: BeatSettings;
  /** Beat mode only: reopens a track made in the pattern editor. */
  onTrackEditPattern?: (clipId: number) => void;
  /** Beat mode only: the kept patterns, for drawing each beat's plays and gaps on its clip. */
  patterns?: SavedPattern[];
  /** Beat mode only: gives a pattern a new length and re-renders its beats. */
  onPatternLength?: (patternId: string, length: PatternLength) => Promise<void>;
  /** Beat mode only: places a pattern track's beat once more, after it. */
  onTrackDuplicateBeat?: (clipId: number) => void;
  /** Beat mode: opens the beat generator with an audio track as the vocal. */
  onTrackGenerateBeat?: (clipId: number) => void;
  /** Opens a stem track to work on the tracks inside it. */
  onTrackOpenStem?: (clipId: number) => void;
  /** Puts the tracks in this order, by clip id. */
  onTrackOrder: (clipIds: number[]) => void;
  /** Moves tracks to new offsets as one change. */
  onMoveTracks: (offsets: Map<number, number>) => void;
  /** Beat mode: the beats picked by their bars, which move together. */
  pickedBeats: number[];
  onPickBeat: (clipId: number, add: boolean) => void;
  onClearPicked: () => void;
  /** The song's sections. The row showing them appears in beat mode, or once there are any. */
  markers: Marker[];
  onMarkerAdd: () => void;
  onMarkerChange: (id: string, changes: Partial<Pick<Marker, "name" | "startSecs">>) => void;
  onMarkerRemove: (id: string) => void;
  /** The loop region, kept while looping is off. */
  loop: LoopRegion | null;
  loopEnabled: boolean;
  onLoopChange: (region: LoopRegion | null) => void;
  onLoopMove: (region: LoopRegion) => void;
  onLoopToggle: () => void;
}

/** Below this many pixels a drag is treated as a click, not a selection. */
const DRAG_THRESHOLD = 3;
/** A dragged track's edge within this many pixels of another's snaps onto it. */
const MAGNET_PX = 10;
/** Height of the bar a track is dragged by in beat mode. */
const GRIP_HEIGHT = 18;

/** A track being dragged along the timeline in beat mode, for the gap readout. */
interface Moving {
  clipId: number;
  gap: number | null;
  snappedTo: "edge" | "grid" | null;
  /** How far it has moved from where the drag started, in seconds. */
  shift: number;
}

export function Timeline({
  tracks,
  view,
  duration,
  playhead,
  onViewChange,
  onSeek,
  onTrackChange,
  onTracksChange,
  onTrackRemove,
  onTrackRename,
  onHoverTimeChange,
  selection,
  onSelectionChange,
  activeClipId,
  onActiveTrackChange,
  tuneDrop,
  beat,
  onTrackEditPattern,
  patterns,
  onPatternLength,
  onTrackDuplicateBeat,
  onTrackGenerateBeat,
  onTrackOpenStem,
  onTrackOrder,
  onMoveTracks,
  pickedBeats,
  onPickBeat,
  onClearPicked,
  markers,
  onMarkerAdd,
  onMarkerChange,
  onMarkerRemove,
  loop,
  loopEnabled,
  onLoopChange,
  onLoopMove,
  onLoopToggle,
}: Props) {
  const showMarkers = beat !== undefined || markers.length > 0;
  // Everything above the first track: the marker row, if shown, and the ruler.
  const headerHeight = RULER_HEIGHT + LOOP_ROW_HEIGHT + (showMarkers ? MARKER_ROW_HEIGHT : 0);
  const rootRef = useRef<HTMLDivElement>(null);
  const tracksRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLCanvasElement>(null);
  const gridRef = useRef<HTMLCanvasElement>(null);
  const [rootWidth, setRootWidth] = useState(0);
  const [rootHeight, setRootHeight] = useState(0);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  // While tracks are dragged: where each one started, drawn as a faint outline.
  const [ghosts, setGhosts] = useState<Map<number, number> | null>(null);

  // In beat mode the copies of a pattern share a row. While a beat is being
  // dragged the rows hold still, so it doesn't jump rows under the pointer.
  const dragging = moving !== null;
  const layoutRef = useRef<number[][] | null>(null);
  const lanes = useMemo(
    () => packLanes(tracks, beat !== undefined, dragging ? layoutRef.current : null),
    [tracks, beat, dragging],
  );
  layoutRef.current = laneIds(lanes, tracks);
  const reorder = useReorder(tracksRef, lanes.length, (from, slot) => onTrackOrder(moveLane(lanes, tracks, from, slot)));
  // Tracks showing an automation lane, and which setting it shows.
  const [automation, setAutomation] = useState<Record<number, AutomationParam>>({});
  // Keyed by the first track on the row, which stays put as copies move.
  const toggleAutomation = (track: Track, key: number) =>
    setAutomation((open) => {
      const next = { ...open };
      if (next[key]) delete next[key];
      // Open on a setting it already automates, else the low-pass, for builds.
      else next[key] = automatedParams(track.fx)[0] ?? "lowpass";
      return next;
    });

  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [headerWidth, setHeaderWidth] = useState(loadHeaderWidth);
  const [resizing, setResizing] = useState(false);
  const toggleCollapsed = () => {
    setCollapsed((current) => {
      saveSetting(COLLAPSED_KEY, current ? "0" : "1");
      return !current;
    });
  };
  const gutter = collapsed ? COLLAPSED_GUTTER : headerWidth;

  // Dragging the column's right edge resizes it; past the snap point it collapses.
  const handleResizeStart = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const root = rootRef.current;
    if (!root) return;
    const left = root.getBoundingClientRect().left;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    setResizing(true);

    let nextCollapsed = collapsed;
    let nextWidth = headerWidth;
    const onMove = (move: PointerEvent) => {
      const width = move.clientX - left;
      // Leave the lanes some room on narrow windows.
      const roomy = Math.min(width, Math.max(MIN_GUTTER, root.clientWidth - 120));
      nextCollapsed = width < COLLAPSE_SNAP;
      if (!nextCollapsed) nextWidth = clampGutter(roomy);
      setCollapsed(nextCollapsed);
      setHeaderWidth(nextWidth);
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      setResizing(false);
      saveSetting(COLLAPSED_KEY, nextCollapsed ? "1" : "0");
      saveSetting(WIDTH_KEY, String(nextWidth));
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  // Double-clicking the edge puts the column back to its default width.
  const resetHeaderWidth = () => {
    setCollapsed(false);
    setHeaderWidth(GUTTER);
    saveSetting(COLLAPSED_KEY, "0");
    saveSetting(WIDTH_KEY, String(GUTTER));
  };
  const gutterRef = useRef(gutter);
  gutterRef.current = gutter;

  const laneWidth = Math.max(0, rootWidth - gutter);

  // The wheel listener is attached once, so current state comes from refs.
  const viewRef = useRef(view);
  viewRef.current = view;
  const laneWidthRef = useRef(laneWidth);
  laneWidthRef.current = laneWidth;
  const durationRef = useRef(duration);
  durationRef.current = duration;

  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setRootWidth(Math.floor(entry.contentRect.width));
      setRootHeight(Math.floor(entry.contentRect.height));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = rulerRef.current;
    if (!canvas || laneWidth <= 0) return;
    const ctx = prepareCanvas(canvas, laneWidth, RULER_HEIGHT);
    if (!ctx) return;

    if (beat) {
      drawBeatRuler(ctx, view, laneWidth, beat.bpm);
      return;
    }

    const visible = view.end - view.start;
    const step = niceTickInterval(visible, laneWidth);
    const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 3;

    ctx.font = "11px ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, monospace";
    ctx.textBaseline = "alphabetic";

    let tick = Math.ceil(view.start / step) * step;
    while (tick <= view.end) {
      const x = Math.round(((tick - view.start) / visible) * laneWidth) + 0.5;
      ctx.fillStyle = WAVE_COLORS.rulerTick;
      ctx.fillRect(x, RULER_HEIGHT - 7, 1, 7);
      ctx.fillStyle = WAVE_COLORS.rulerText;
      ctx.fillText(formatTime(tick, decimals), x + 4, RULER_HEIGHT - 11);
      tick += step;
    }
  }, [view, laneWidth, beat]);

  // Beat mode: bar, beat and snap lines behind the playhead, across every lane.
  const gridHeight = Math.max(0, rootHeight - headerHeight);
  useEffect(() => {
    const canvas = gridRef.current;
    if (!canvas || !beat || laneWidth <= 0 || gridHeight <= 0) return;
    const ctx = prepareCanvas(canvas, laneWidth, gridHeight);
    if (!ctx) return;
    drawBeatGrid(ctx, view, laneWidth, gridHeight, beat);
  }, [view, laneWidth, gridHeight, beat]);

  // Snapping is beat mode's; in editor mode times pass through untouched.
  const snap = useCallback((seconds: number) => (beat ? snapTime(seconds, beat) : seconds), [beat]);

  const timeAtClientX = useCallback((clientX: number) => {
    const element = rootRef.current;
    const width = laneWidthRef.current;
    if (!element || width <= 0) return 0;
    const rect = element.getBoundingClientRect();
    const x = Math.min(Math.max(clientX - rect.left - gutterRef.current, 0), width);
    return xToTime(x, viewRef.current, width);
  }, []);

  // Wheel: zoom with ⌘/Ctrl, pan with shift or a horizontal gesture. A plain
  // vertical wheel is left alone so the track list can scroll.
  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;

    const onWheel = (event: WheelEvent) => {
      const width = laneWidthRef.current;
      if (width <= 0) return;
      const rect = element.getBoundingClientRect();
      if (event.clientX - rect.left < gutterRef.current) return;

      const current = viewRef.current;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const ratio = Math.min(
          Math.max((event.clientX - rect.left - gutterRef.current) / width, 0),
          1,
        );
        onViewChange(zoomView(current, Math.exp(event.deltaY * 0.005), ratio, durationRef.current));
        return;
      }

      const horizontal = event.shiftKey
        ? event.deltaY
        : Math.abs(event.deltaX) > Math.abs(event.deltaY)
          ? event.deltaX
          : 0;
      if (horizontal !== 0) {
        event.preventDefault();
        onViewChange(
          panView(current, horizontal * secondsPerPixel(current, width), durationRef.current),
        );
      }
    };

    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [onViewChange]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.button !== 0 || event.clientX - rect.left < gutter) return;
    const element = event.currentTarget;
    // Stop the browser starting a text selection, whose autoscroll would
    // scroll the track list (or the page) under the drag.
    event.preventDefault();
    element.setPointerCapture(event.pointerId);

    // Alt-drag slides the view; a plain drag selects; a click without a drag seeks.
    if (event.altKey) {
      const startX = event.clientX;
      const startView = viewRef.current;
      const onMove = (move: PointerEvent) => {
        const delta =
          (startX - move.clientX) * secondsPerPixel(startView, laneWidthRef.current);
        onViewChange(panView(startView, delta, durationRef.current));
      };
      const onUp = () => {
        element.removeEventListener("pointermove", onMove);
        element.removeEventListener("pointerup", onUp);
      };
      element.addEventListener("pointermove", onMove);
      element.addEventListener("pointerup", onUp);
      return;
    }

    // Which track was hit? The ruler and the empty space below the tracks have none.
    // A beat's bar names its copy; elsewhere on a shared row, the copy under the pointer.
    const target = event.target as HTMLElement;
    const grip = target.closest<HTMLElement>(".track__grip[data-clip-id]");
    const row = target.closest<HTMLElement>("[data-lane]");
    const lane = row ? lanes[Number(row.dataset.lane)] : undefined;
    const track = grip
      ? tracks.find((t) => t.clip.id === Number(grip.dataset.clipId)) ?? null
      : lane
        ? tracks[memberAt(lane, tracks, timeAtClientX(event.clientX))] ?? null
        : null;
    if (track) onActiveTrackChange(track.clip.id);

    // ⌘/Ctrl-drag, or in beat mode a drag on the track's bar, slides the track
    // along the timeline. In beat mode it snaps to the grid and onto the edges
    // of other tracks, so beats can sit back to back; Shift places it freely.
    const onGrip = (event.target as HTMLElement).closest(".track__grip") !== null;
    if (track && (onGrip || event.metaKey || event.ctrlKey)) {
      const startX = event.clientX;
      // Measured once: the view may refit as the session grows mid-drag.
      const perPixel = secondsPerPixel(viewRef.current, laneWidthRef.current);
      // Dragging a picked beat moves every picked beat with it.
      const group = pickedBeats.includes(track.clip.id)
        ? tracks.filter((t) => pickedBeats.includes(t.clip.id))
        : [track];
      const groupIds = new Set(group.map((t) => t.clip.id));
      const starts = new Map(group.map((t) => [t.clip.id, t.offset]));
      const others: Span[] = tracks
        .filter((t) => !groupIds.has(t.clip.id))
        .map((t) => ({ start: t.offset, end: t.offset + t.clip.durationSecs }));
      const neighbours = gapNeighbours(track, tracks, groupIds);
      let dragged = false;
      // What the beat was last snapped to, so the tick plays only when that changes.
      let lastSnap: "edge" | "grid" | null = null;
      const onMove = (move: PointerEvent) => {
        if (!dragged && Math.abs(move.clientX - startX) < DRAG_THRESHOLD) return;
        if (!dragged) {
          dragged = true;
          setGhosts(starts);
          window.addEventListener("keydown", onKey, true);
        }
        const raw = track.offset + (move.clientX - startX) * perPixel;
        if (!beat) {
          onMoveTracks(shiftGroup(starts, raw - track.offset));
          return;
        }
        // The beat under the pointer leads; the rest keep their distance from it.
        const placed = snapMove(raw, track.clip.durationSecs, others, beat, MAGNET_PX * perPixel, move.shiftKey);
        if (shouldTick(lastSnap, placed.snappedTo)) playSnapTick(placed.snappedTo);
        lastSnap = placed.snappedTo;
        const moved = shiftGroup(starts, placed.offset - track.offset);
        onMoveTracks(moved);
        const lead = moved.get(track.clip.id)!;
        setMoving({
          clipId: track.clip.id,
          gap: gapBefore(lead, neighbours),
          snappedTo: placed.snappedTo,
          shift: lead - track.offset,
        });
      };
      const finish = () => {
        setMoving(null);
        setGhosts(null);
        element.removeEventListener("pointermove", onMove);
        element.removeEventListener("pointerup", onUp);
        window.removeEventListener("keydown", onKey, true);
      };
      const onUp = (up: PointerEvent) => {
        // A click on a beat's bar picks it; Shift-click adds it to the picked ones.
        if (!dragged && onGrip) onPickBeat(track.clip.id, up.shiftKey);
        finish();
      };
      // Esc mid-drag puts everything back where it started.
      const onKey = (key: KeyboardEvent) => {
        if (key.key !== "Escape") return;
        key.preventDefault();
        key.stopPropagation();
        onMoveTracks(new Map(starts));
        finish();
      };
      element.addEventListener("pointermove", onMove);
      element.addEventListener("pointerup", onUp);
      return;
    }

    // Anywhere else on the timeline lets go of the picked beats.
    onClearPicked();

    const startX = event.clientX;
    const startTime = timeAtClientX(event.clientX);
    let dragged = false;

    const onMove = (move: PointerEvent) => {
      if (!dragged && Math.abs(move.clientX - startX) < DRAG_THRESHOLD) return;
      dragged = true;
      if (!track) return;

      // Selections are kept in clip time, which is what the edits work in.
      const from = snap(startTime) - track.offset;
      const to = snap(timeAtClientX(move.clientX)) - track.offset;
      onSelectionChange({
        clipId: track.clip.id,
        start: Math.max(0, Math.min(from, to)),
        end: Math.min(track.clip.durationSecs, Math.max(from, to)),
      });
    };

    const onUp = () => {
      if (!dragged) {
        onSelectionChange(null);
        onSeek(snap(startTime));
      }
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
    };

    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left - gutter;
    if (x < 0 || x > laneWidth) {
      setHoverX(null);
      onHoverTimeChange(null);
      return;
    }
    setHoverX(x);
    onHoverTimeChange(timeAtClientX(event.clientX));
  };

  const handlePointerLeave = () => {
    setHoverX(null);
    onHoverTimeChange(null);
  };

  const anySoloed = tracks.some((track) => track.soloed);

  return (
    <div
      ref={rootRef}
      className={`timeline${collapsed ? " timeline--collapsed" : ""}${
        resizing ? " timeline--resizing" : ""
      }`}
      style={{ ["--gutter" as string]: `${gutter}px` }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      {showMarkers && (
        <div className="timeline__ruler-row timeline__marker-row" style={{ height: MARKER_ROW_HEIGHT }}>
          <div className="timeline__gutter-cell timeline__marker-head">
            {!collapsed && <span className="timeline__marker-title">Sections</span>}
            <button
              type="button"
              className="timeline__marker-add"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={onMarkerAdd}
              title="Mark a section (Intro, Build, Drop…) at the playhead's bar"
              aria-label="Add a section marker at the playhead"
            >
              +
            </button>
          </div>
          <MarkerRow
            markers={markers}
            view={view}
            width={laneWidth}
            duration={duration}
            beat={beat}
            onSeek={onSeek}
            onChange={onMarkerChange}
            onRemove={onMarkerRemove}
          />
        </div>
      )}
      <div className="timeline__ruler-row timeline__loop-row" style={{ height: LOOP_ROW_HEIGHT }}>
        <div className="timeline__gutter-cell timeline__marker-head">
          {!collapsed && <span className="timeline__marker-title">Loop</span>}
          <button
            type="button"
            className={`timeline__loop-toggle${loopEnabled ? " timeline__loop-toggle--on" : ""}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onLoopToggle}
            disabled={!loop}
            aria-pressed={loopEnabled}
            title={loop ? (loopEnabled ? "Stop looping (L)" : "Loop again (L)") : "Drag along the strip to mark a loop, or press Shift+L"}
            aria-label="Loop on or off"
          >
            ⟳
          </button>
        </div>
        <LoopRow
          region={loop}
          enabled={loopEnabled}
          view={view}
          width={laneWidth}
          duration={duration}
          markers={markers}
          beat={beat}
          onChange={onLoopChange}
          onMove={onLoopMove}
          onToggle={onLoopToggle}
        />
      </div>
      <div className="timeline__ruler-row">
        <div className="timeline__gutter-cell">
          <button
            type="button"
            className="timeline__collapse"
            onClick={toggleCollapsed}
            title={collapsed ? "Expand the track headers" : "Collapse the track headers"}
            aria-label={collapsed ? "Expand the track headers" : "Collapse the track headers"}
            aria-expanded={!collapsed}
          >
            {collapsed ? "»" : "«"}
          </button>
        </div>
        <canvas ref={rulerRef} className="timeline__ruler" style={{ height: RULER_HEIGHT }} />
      </div>

      <div className="timeline__tracks" ref={tracksRef}>
        {lanes.map((lane, index) => {
          const colors = trackColors(index);
          // The header speaks for one copy on the row (its name, start and delete);
          // its mixer and effects settings go to every copy.
          const track = tracks[laneFocus(lane, tracks, activeClipId)];
          const members = lane.members.map((member) => tracks[member]);
          const ids = members.map((member) => member.clip.id);
          const lead = members[0].clip.id;
          const laneParam = automation[lead];
          const changeRow = (changes: Partial<Track>) => {
            const shared: Partial<Track> = {};
            const own: Partial<Track> = {};
            for (const [key, value] of Object.entries(changes)) {
              const target = (SHARED_SETTINGS as readonly string[]).includes(key) ? shared : own;
              (target as Record<string, unknown>)[key] = value;
            }
            if (Object.keys(shared).length > 0) onTracksChange(ids, shared);
            if (Object.keys(own).length > 0) onTrackChange(track.clip.id, own);
          };
          const selected = selection ? members.find((member) => member.clip.id === selection.clipId) : undefined;
          const dropOn =
            tuneDrop && tuneDrop.kind !== "new" ? members.find((member) => member.clip.id === tuneDrop.clipId) : undefined;
          return (
            <div
              key={lead}
              className={`track${ids.includes(activeClipId ?? NaN) ? " track--active" : ""}${reorder.itemClass(
                index,
              )}`}
              style={
                laneParam
                  ? { height: TRACK_HEIGHT + LANE_HEIGHT, gridTemplateRows: `${TRACK_HEIGHT}px ${LANE_HEIGHT}px` }
                  : { height: TRACK_HEIGHT }
              }
              data-clip-id={track.clip.id}
              data-lane={index}
            >
              <TrackHeader
                track={track}
                colors={colors}
                index={index}
                collapsed={collapsed}
                dragHandle={reorder.handleProps(index)}
                onChange={changeRow}
                copies={members.length}
                onRemove={() => onTrackRemove(track.clip.id)}
                onRename={(name) => onTrackRename(track.clip.id, name)}
                bpm={beat?.bpm}
                onEditPattern={
                  onTrackEditPattern && track.patternId
                    ? () => onTrackEditPattern(track.clip.id)
                    : undefined
                }
                onDuplicateBeat={
                  onTrackDuplicateBeat && track.patternId
                    ? () => onTrackDuplicateBeat(track.clip.id)
                    : undefined
                }
                onGenerateBeat={
                  onTrackGenerateBeat && !track.patternId
                    ? () => onTrackGenerateBeat(track.clip.id)
                    : undefined
                }
                onOpenStem={
                  onTrackOpenStem && track.stemId
                    ? () => onTrackOpenStem(track.clip.id)
                    : undefined
                }
                onToggleAutomation={() => toggleAutomation(track, lead)}
                automationOpen={laneParam !== undefined}
                automated={automatedParams(track.fx).length > 0}
              />
              <div className="track__lane">
                {members.map((member) => (
                  <TrackWaveform
                    key={member.clip.id}
                    clip={member.clip}
                    offset={member.offset}
                    view={view}
                    width={laneWidth}
                    height={TRACK_HEIGHT - 2}
                    colors={colors}
                    dimmed={!member.inMaster || member.muted || (anySoloed && !member.soloed)}
                  />
                ))}
                {ghosts &&
                  members.map((member) => {
                    const from = ghosts.get(member.clip.id);
                    if (from === undefined || Math.abs(from - member.offset) < 1e-6) return null;
                    const left = timeToX(from, view, laneWidth);
                    const right = timeToX(from + member.clip.durationSecs, view, laneWidth);
                    if (right <= 0 || left >= laneWidth) return null;
                    return (
                      <div
                        key={`ghost-${member.clip.id}`}
                        className="track__ghost"
                        style={{ left, width: right - left, borderColor: colors.peak }}
                      >
                        <span className="track__ghost-label">was here · Esc to put back</span>
                      </div>
                    );
                  })}
                {beat &&
                  members.map((member) => (
                    <TrackGrip
                      key={member.clip.id}
                      track={member}
                      view={view}
                      laneWidth={laneWidth}
                      color={colors.peak}
                      moving={moving?.clipId === member.clip.id ? moving : null}
                      picked={pickedBeats.includes(member.clip.id)}
                      focused={members.length > 1 && member === track}
                      bpm={beat.bpm}
                    />
                  ))}
                {beat &&
                  onPatternLength &&
                  members.map((member) => {
                    const saved = member.patternId ? patterns?.find((p) => p.id === member.patternId) : undefined;
                    if (!saved || moving?.clipId === member.clip.id) return null;
                    return (
                      <ClipSections
                        key={`sections-${member.clip.id}`}
                        track={member}
                        pattern={saved.pattern}
                        view={view}
                        laneWidth={laneWidth}
                        onChange={(length) => onPatternLength(saved.id, length)}
                      />
                    );
                  })}
                {beat &&
                  members.map(
                    (member) =>
                      member.patternId &&
                      moving?.clipId !== member.clip.id && (
                        <GapLabel
                          key={member.clip.id}
                          track={member}
                          tracks={tracks}
                          view={view}
                          laneWidth={laneWidth}
                          bpm={beat.bpm}
                          onMoveTracks={onMoveTracks}
                        />
                      ),
                  )}
                {selection && selected && (
                  <div
                    className="track__selection"
                    style={{
                      left: timeToX(selected.offset + selection.start, view, laneWidth),
                      width: Math.max(
                        1,
                        timeToX(selected.offset + selection.end, view, laneWidth) -
                          timeToX(selected.offset + selection.start, view, laneWidth),
                      ),
                    }}
                  />
                )}
                {tuneDrop && dropOn && (
                  <div
                    className="track__drop"
                    style={{
                      // Pinned inside the lane, so it shows even when that
                      // end of the track is scrolled out of view.
                      left: Math.min(
                        Math.max(
                          timeToX(
                            dropOn.offset + (tuneDrop.kind === "after" ? dropOn.clip.durationSecs : 0),
                            view,
                            laneWidth,
                          ),
                          0,
                        ),
                        Math.max(0, laneWidth - 3),
                      ),
                    }}
                  />
                )}
              </div>
              {laneParam && (
                <>
                  <div className="automation__head" onPointerDown={(event) => event.stopPropagation()}>
                    {!collapsed && (
                      <>
                        <select
                          value={laneParam}
                          onChange={(event) =>
                            setAutomation((open) => ({ ...open, [lead]: event.target.value as AutomationParam }))
                          }
                          aria-label={`Setting to automate on ${track.clip.name}`}
                          title={AUTOMATION_PARAMS.find((p) => p.param === laneParam)?.hint}
                        >
                          {AUTOMATION_PARAMS.map(({ param, label }) => (
                            <option key={param} value={param}>
                              {label}
                              {automatedParams(track.fx).includes(param) ? " •" : ""}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn--small"
                          disabled={!automatedParams(track.fx).includes(laneParam)}
                          onClick={() => onTracksChange(ids, { fx: withLane(track.fx, laneParam, []) })}
                          title="Remove every point on this lane"
                        >
                          Clear
                        </button>
                        <span className="automation__hint">Click to add · drag · double-click to remove</span>
                      </>
                    )}
                  </div>
                  <AutomationLane
                    track={track}
                    param={laneParam}
                    view={view}
                    width={laneWidth}
                    height={LANE_HEIGHT - 1}
                    color={colors.peak}
                    beat={beat}
                    onChange={(fx) => onTracksChange(ids, { fx })}
                  />
                </>
              )}
            </div>
          );
        })}
      </div>

      <div className="timeline__overlay">
        {beat && (
          <canvas
            ref={gridRef}
            className="timeline__grid"
            style={{ top: headerHeight, height: gridHeight }}
          />
        )}
        {markers.map((marker) => {
          if (marker.startSecs < view.start || marker.startSecs > view.end) return null;
          return (
            <div
              key={marker.id}
              className="timeline__marker-line"
              style={{
                top: headerHeight,
                transform: `translateX(${timeToX(marker.startSecs, view, laneWidth)}px)`,
                background: sectionColor(marker.name),
              }}
            />
          );
        })}
        {loop && loopEnabled && loop.end > view.start && loop.start < view.end && (
          <div
            className="timeline__loop-shade"
            style={{
              top: headerHeight,
              left: Math.max(0, timeToX(loop.start, view, laneWidth)),
              width: Math.max(
                0,
                Math.min(laneWidth, timeToX(loop.end, view, laneWidth)) - Math.max(0, timeToX(loop.start, view, laneWidth)),
              ),
            }}
          />
        )}
        {hoverX !== null && (
          <div className="timeline__hover-line" style={{ transform: `translateX(${hoverX}px)` }} />
        )}
        <PlayheadLine playhead={playhead} view={view} laneWidth={laneWidth} />
      </div>

      <div
        className="timeline__resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the track headers"
        title="Drag to resize, double-click to reset"
        onPointerDown={handleResizeStart}
        onPointerMove={(event) => event.stopPropagation()}
        onDoubleClick={resetHeaderWidth}
      />
    </div>
  );
}

/**
 * Beat mode: the bar along the top of a track's clip that drags it along the
 * timeline. While it moves it shows the gap to the track before it.
 */
function TrackGrip({
  track,
  view,
  laneWidth,
  color,
  moving,
  picked,
  focused,
  bpm,
}: {
  track: Track;
  view: ViewRange;
  laneWidth: number;
  color: string;
  moving: Moving | null;
  picked: boolean;
  /** On a shared row, the copy the row's header is showing. */
  focused: boolean;
  bpm: number;
}) {
  const start = timeToX(track.offset, view, laneWidth);
  const end = timeToX(track.offset + track.clip.durationSecs, view, laneWidth);
  const left = Math.max(start, 0);
  const right = Math.min(end, laneWidth);
  if (right <= left) return null;
  const snapped = moving?.snappedTo === "edge" ? " · snapped to beat edge" : moving?.snappedTo === "grid" ? " · on the grid" : "";
  return (
    <>
      <div
        className={`track__grip${moving ? " track__grip--moving" : ""}${picked ? " track__grip--picked" : ""}${
          focused ? " track__grip--focused" : ""
        }`}
        style={{ left, width: right - left, height: GRIP_HEIGHT, borderColor: color }}
        data-clip-id={track.clip.id}
        title="Drag to move this beat; it snaps to the grid and to other beats (Shift-drag places it freely). Click to pick it, Shift-click to pick several, then drag or use ←/→ to move them together"
      >
        <span className="track__grip-name">{track.clip.name}</span>
      </div>
      {moving && (
        <div className="track__gap" style={{ left: Math.min(Math.max(start, 0), Math.max(0, laneWidth - 180)), top: GRIP_HEIGHT + 4 }}>
          {moving.gap === null ? "first beat" : `gap ${formatGap(moving.gap, bpm)}`}
          {" · "}
          {formatShift(moving.shift, bpm)}
          {snapped}
        </div>
      )}
    </>
  );
}

/**
 * Beat mode: the gap between a beat and the copy of its pattern before it,
 * drawn across the empty stretch ahead of it. Click it to type an exact gap;
 * this beat and the copies after it move to make it so.
 */
function GapLabel({
  track,
  tracks,
  view,
  laneWidth,
  bpm,
  onMoveTracks,
}: {
  track: Track;
  tracks: Track[];
  view: ViewRange;
  laneWidth: number;
  bpm: number;
  onMoveTracks: (offsets: Map<number, number>) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const gap = gapBefore(track.offset, gapNeighbours(track, tracks));
  if (gap === null || (gap < 1e-6 && draft === null)) return null;

  const from = timeToX(track.offset - gap, view, laneWidth);
  const to = timeToX(track.offset, view, laneWidth);
  const left = Math.max(from, 0);
  const right = Math.min(to, laneWidth);
  if (right <= left && draft === null) return null;

  const commitGap = () => {
    if (draft === null) return;
    const wanted = parseGap(draft, bpm);
    if (wanted === null) {
      setInvalid(true);
      return;
    }
    const delta = wanted - gap;
    // This beat and every later copy of its pattern move together, keeping their own gaps.
    const later = tracks.filter((t) => t.patternId === track.patternId && t.offset >= track.offset - 1e-6);
    if (Math.abs(delta) > 1e-6) onMoveTracks(shiftGroup(new Map(later.map((t) => [t.clip.id, t.offset])), delta));
    setDraft(null);
    setInvalid(false);
  };

  return (
    <div
      className="track__gap-span"
      style={{ left, width: Math.max(right - left, 0), top: 0, height: GRIP_HEIGHT }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {draft === null ? (
        <button
          type="button"
          className="track__gap-label"
          onClick={() => setDraft(formatGap(gap, bpm))}
          title="Gap since the last copy of this beat. Click to type an exact one, such as 2 bars or 3 beats"
        >
          ↔ {formatGap(gap, bpm)}
        </button>
      ) : (
        <input
          className={`track__gap-input${invalid ? " track__gap-input--invalid" : ""}`}
          value={draft}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onBlur={() => {
            setDraft(null);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") commitGap();
            if (event.key === "Escape") {
              setDraft(null);
              setInvalid(false);
            }
          }}
          aria-label="Gap before this beat, such as 2 bars or 3 beats"
          title="Such as 2 bars, 1 bar 2 beats, or 3 (beats). Enter to set, Esc to cancel"
        />
      )}
    </div>
  );
}

/** Pixels between labels on the beat ruler, at the least. */
/**
 * The playhead line. It moves every frame during playback, so it subscribes on
 * its own and the rest of the timeline doesn't re-render with it.
 */
function PlayheadLine({
  playhead,
  view,
  laneWidth,
}: {
  playhead: Playhead;
  view: ViewRange;
  laneWidth: number;
}) {
  const position = usePlayhead(playhead);
  if (position < view.start || position > view.end) return null;
  return (
    <div
      className="timeline__playhead"
      style={{ transform: `translateX(${timeToX(position, view, laneWidth)}px)` }}
    >
      <span className="timeline__playhead-cap" />
    </div>
  );
}

const BAR_LABEL_MIN_PX = 44;

/** Bars numbered from 1, with beat ticks once there is room for them. */
function drawBeatRuler(
  ctx: CanvasRenderingContext2D,
  view: ViewRange,
  width: number,
  bpm: number,
) {
  const visible = view.end - view.start;
  if (visible <= 0) return;
  const pxPerSecond = width / visible;
  const bar = barSeconds(bpm);
  const beat = beatSeconds(bpm);
  const pxPerBar = bar * pxPerSecond;
  const pxPerBeat = beat * pxPerSecond;

  // Label every 1, 2, 4, 8… bars, whatever leaves room for the numbers.
  let labelEvery = 1;
  while (labelEvery * pxPerBar < BAR_LABEL_MIN_PX && labelEvery < 4096) labelEvery *= 2;

  ctx.font = "11px ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, monospace";
  ctx.textBaseline = "alphabetic";

  if (pxPerBeat >= 8) {
    ctx.fillStyle = WAVE_COLORS.rulerTick;
    let index = Math.ceil(view.start / beat);
    for (let t = index * beat; t <= view.end; t = ++index * beat) {
      const x = Math.round((t - view.start) * pxPerSecond) + 0.5;
      ctx.fillRect(x, RULER_HEIGHT - 4, 1, 4);
      // Zoomed right in, beats get their own bar.beat label.
      if (pxPerBeat >= 56 && index % 4 !== 0) {
        ctx.fillStyle = WAVE_COLORS.rulerText;
        ctx.globalAlpha = 0.6;
        ctx.fillText(`${Math.floor(index / 4) + 1}.${(index % 4) + 1}`, x + 3, RULER_HEIGHT - 11);
        ctx.globalAlpha = 1;
        ctx.fillStyle = WAVE_COLORS.rulerTick;
      }
    }
  }

  let barIndex = Math.ceil(view.start / bar);
  for (let t = barIndex * bar; t <= view.end; t = ++barIndex * bar) {
    if (barIndex % labelEvery !== 0) continue;
    const x = Math.round((t - view.start) * pxPerSecond) + 0.5;
    ctx.fillStyle = WAVE_COLORS.rulerTick;
    ctx.fillRect(x, RULER_HEIGHT - 10, 1, 10);
    ctx.fillStyle = WAVE_COLORS.rulerText;
    ctx.fillText(String(barIndex + 1), x + 4, RULER_HEIGHT - 11);
  }
}

/** Vertical lines for bars, beats and the snap division, faintest last. */
function drawBeatGrid(
  ctx: CanvasRenderingContext2D,
  view: ViewRange,
  width: number,
  height: number,
  settings: BeatSettings,
) {
  const visible = view.end - view.start;
  if (visible <= 0) return;
  const pxPerSecond = width / visible;

  const layer = (step: number | null, color: string, minPx: number) => {
    if (step === null || step * pxPerSecond < minPx) return;
    ctx.fillStyle = color;
    let index = Math.ceil(view.start / step);
    for (let t = index * step; t <= view.end; t = ++index * step) {
      ctx.fillRect(Math.round((t - view.start) * pxPerSecond), 0, 1, height);
    }
  };

  const snap = gridSeconds(settings.snap, settings.bpm);
  const beat = beatSeconds(settings.bpm);
  if (snap !== null && snap < beat) layer(snap, "rgba(255, 255, 255, 0.025)", 6);
  layer(beat, "rgba(255, 255, 255, 0.05)", 6);
  layer(barSeconds(settings.bpm), "rgba(138, 185, 255, 0.16)", 4);
}
