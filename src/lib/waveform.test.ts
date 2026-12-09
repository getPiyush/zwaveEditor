import { describe, expect, it } from "vitest";

import { clampView, niceTickInterval, panView, timeToX, xToTime, zoomView } from "./waveform";

describe("the visible range", () => {
  it("stays inside the session, keeping its span where it can", () => {
    expect(clampView({ start: -2, end: 3 }, 10)).toEqual({ start: 0, end: 5 });
    expect(clampView({ start: 8, end: 13 }, 10)).toEqual({ start: 5, end: 10 });
    expect(clampView({ start: 0, end: 50 }, 10)).toEqual({ start: 0, end: 10 });
  });

  it("zooms around the anchor, keeping that moment where it was", () => {
    const view = zoomView({ start: 2, end: 6 }, 0.5, 0.25, 100);
    expect(view).toEqual({ start: 2.5, end: 4.5 });
    // The anchor, a quarter of the way across, is still at 3.
    expect(view.start + (view.end - view.start) * 0.25).toBe(3);
  });

  it("stops zooming in at a few samples", () => {
    const view = zoomView({ start: 1, end: 1.001 }, 1e-6, 0.5, 10);
    expect(view.end - view.start).toBeGreaterThan(0.0001);
  });

  it("pans without leaving the session", () => {
    expect(panView({ start: 1, end: 3 }, 2, 10)).toEqual({ start: 3, end: 5 });
    expect(panView({ start: 1, end: 3 }, -5, 10)).toEqual({ start: 0, end: 2 });
  });

  it("maps between time and pixels both ways", () => {
    const view = { start: 10, end: 20 };
    expect(timeToX(15, view, 400)).toBe(200);
    expect(xToTime(200, view, 400)).toBe(15);
    expect(xToTime(timeToX(12.5, view, 333), view, 333)).toBeCloseTo(12.5);
  });

  it("spaces ruler ticks at least the given distance apart", () => {
    const step = niceTickInterval(60, 1200);
    expect(step * (1200 / 60)).toBeGreaterThanOrEqual(80);
    expect(niceTickInterval(60, 1200)).toBe(5);
    expect(niceTickInterval(1e9, 100)).toBe(3600);
  });
});
