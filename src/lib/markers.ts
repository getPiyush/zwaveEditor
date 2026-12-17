import type { Marker } from "../types";

/** The order sections usually come in, which new markers are named by. */
const SONG_FORM = ["Intro", "Build", "Drop", "Breakdown", "Build", "Drop", "Outro"];

/** A name for the next marker: the next section in a typical EDM song. */
export function nextMarkerName(markers: Marker[]): string {
  return SONG_FORM[Math.min(markers.length, SONG_FORM.length - 1)];
}

/** The names offered when a marker is renamed. */
export const SECTION_NAMES = ["Intro", "Verse", "Build", "Drop", "Breakdown", "Bridge", "Chorus", "Outro"];

/** A colour for a section, by what it is called, so drops and builds stand out. */
export function sectionColor(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("drop") || n.includes("chorus")) return "#ff5c8a";
  if (n.includes("build") || n.includes("rise")) return "#f5b14c";
  if (n.includes("break") || n.includes("bridge")) return "#5aa9ff";
  if (n.includes("verse")) return "#7ad97a";
  return "#9aa4b5";
}

/** Each marker with where its section ends: at the next marker, or at `end`. */
export function sections(markers: Marker[], end: number): { marker: Marker; end: number }[] {
  return markers.map((marker, i) => ({
    marker,
    end: Math.max(markers[i + 1]?.startSecs ?? end, marker.startSecs),
  }));
}
