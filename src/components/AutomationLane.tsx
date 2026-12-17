import { useRef, useState } from "react";

import { formatValue, laneOf, neutral, withLane } from "../lib/automation";
import { snapTime } from "../lib/beat";
import { timeToX, xToTime } from "../lib/waveform";
import type { AutomationParam, AutomationPoint, BeatSettings, Track, TrackFx, ViewRange } from "../types";

interface Props {
  track: Track;
  param: AutomationParam;
  view: ViewRange;
  width: number;
  height: number;
  color: string;
  /** Beat mode: points snap to the grid. */
  beat?: BeatSettings;
  onChange: (fx: TrackFx) => void;
}

/** Room above and below the curve, so points at 0 and 1 can still be grabbed. */
const PAD = 6;
/** How close, in pixels, a click must be to a point to pick it up. */
const HIT = 8;

/**
 * One automation lane under a track: a line through its points over the
 * track's length. Click to add a point, drag one to move it, double-click
 * one to remove it. Points snap to the beat grid; Shift places them freely.
 */
export function AutomationLane({ track, param, view, width, height, color, beat, onChange }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const points = laneOf(track.fx, param);
  const [dragging, setDragging] = useState<number | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null);

  const span = height - PAD * 2;
  const toY = (value: number) => PAD + (1 - value) * span;
  const toValue = (y: number) => Math.min(Math.max(1 - (y - PAD) / span, 0), 1);
  const toX = (time: number) => timeToX(track.offset + time, view, width);
  const length = track.clip.durationSecs;

  /** A track time from a pointer, snapped in beat mode unless Shift is held. */
  const timeAt = (clientX: number, free: boolean) => {
    const rect = svg.current!.getBoundingClientRect();
    const session = xToTime(clientX - rect.left, view, width);
    const placed = beat && !free ? snapTime(session, beat) : session;
    return Math.min(Math.max(placed - track.offset, 0), length);
  };
  const valueAtPointer = (clientY: number) => toValue(clientY - svg.current!.getBoundingClientRect().top);

  const commit = (next: AutomationPoint[]) => onChange(withLane(track.fx, param, next));

  const startDrag = (index: number, list: AutomationPoint[], event: React.PointerEvent) => {
    const element = svg.current!;
    element.setPointerCapture(event.pointerId);
    setDragging(index);
    // The point keeps its identity while it moves, even past its neighbours.
    const moving = list[index];
    const others = list.filter((_, i) => i !== index);
    const onMove = (move: PointerEvent) => {
      const point = { time: timeAt(move.clientX, move.shiftKey), value: valueAtPointer(move.clientY) };
      Object.assign(moving, point);
      commit([...others, { ...moving }]);
      const rect = element.getBoundingClientRect();
      setHover({ x: move.clientX - rect.left, y: move.clientY - rect.top, text: formatValue(param, point.value) });
    };
    const onUp = () => {
      setDragging(null);
      setHover(null);
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", onUp);
    };
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
    element.addEventListener("pointercancel", onUp);
  };

  const nearest = (clientX: number, clientY: number): number => {
    const rect = svg.current!.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best = -1;
    let bestDistance = HIT;
    points.forEach((p, i) => {
      const distance = Math.hypot(toX(p.time) - x, toY(p.value) - y);
      if (distance <= bestDistance) {
        best = i;
        bestDistance = distance;
      }
    });
    return best;
  };

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    // The timeline underneath would seek or select.
    event.stopPropagation();
    if (event.button !== 0) return;
    event.preventDefault();
    const hit = nearest(event.clientX, event.clientY);
    if (hit >= 0) {
      startDrag(hit, points.map((p) => ({ ...p })), event);
      return;
    }
    const added = { time: timeAt(event.clientX, event.shiftKey), value: valueAtPointer(event.clientY) };
    const list = [...points.map((p) => ({ ...p })), added];
    commit(list);
    startDrag(list.length - 1, list, event);
  };

  const onDoubleClick = (event: React.MouseEvent<SVGSVGElement>) => {
    event.stopPropagation();
    const hit = nearest(event.clientX, event.clientY);
    if (hit >= 0) commit(points.filter((_, i) => i !== hit));
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    event.stopPropagation();
    if (dragging !== null) return;
    const rect = svg.current!.getBoundingClientRect();
    const hit = nearest(event.clientX, event.clientY);
    const value = hit >= 0 ? points[hit].value : valueAtPointer(event.clientY);
    setHover({ x: event.clientX - rect.left, y: event.clientY - rect.top, text: formatValue(param, value) });
  };

  // The line holds the first point's value back to the track's start and the
  // last's on to its end; with no points it rests where it changes nothing.
  const start = toX(0);
  const end = toX(length);
  const line =
    points.length === 0
      ? [`${start},${toY(neutral(param))}`, `${end},${toY(neutral(param))}`]
      : [
          `${start},${toY(points[0].value)}`,
          ...points.map((p) => `${toX(p.time)},${toY(p.value)}`),
          `${end},${toY(points[points.length - 1].value)}`,
        ];

  return (
    <div className="automation__lane" style={{ height }}>
      <svg
        ref={svg}
        width={width}
        height={height}
        className="automation__svg"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={() => dragging === null && setHover(null)}
        onDoubleClick={onDoubleClick}
        role="img"
        aria-label={`${param} automation for ${track.clip.name}`}
      >
        <rect x={start} y={0} width={Math.max(end - start, 0)} height={height} className="automation__span" />
        <polyline points={line.join(" ")} fill="none" stroke={color} strokeWidth={1.5} opacity={points.length ? 1 : 0.35} />
        {points.map((p, i) => (
          <circle
            key={i}
            cx={toX(p.time)}
            cy={toY(p.value)}
            r={dragging === i ? 5 : 4}
            fill={color}
            stroke="#0b0f16"
            strokeWidth={1.5}
          />
        ))}
      </svg>
      {hover && (
        <span
          className="automation__readout"
          style={{ left: Math.min(hover.x + 10, Math.max(width - 90, 0)), top: Math.max(hover.y - 22, 0) }}
        >
          {hover.text}
        </span>
      )}
    </div>
  );
}
