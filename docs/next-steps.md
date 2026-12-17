# Next steps

Where the beat-editing and EDM work stands, for picking it up in a later session.

- Branch: `claude/vibrant-hawking-9uztao`
- Pull request: #11, open. Its description lists everything added so far.

## Done

- **Beat dragging:** drag, snap, copies, picks, nudge and gap labels.
- **Sound:**
  - sidechain ducking
  - the EDM synth
  - automation lanes
  - transitions
  - section markers
  - velocity per step
  - chord and arpeggio tool
  - EQ, compressor and distortion
  - pitch glide
- **Arrangement:** loop region and genre templates.
- **Loudness meter:** LUFS, true peak and targets, plus matching a target.
- **Step sizes:** 1/32 steps and triplets.
- **Audio edits:** time-stretch, pitch shift, reverse, and loop slicing into chop patterns.
- **Shared rows:** all copies of a beat on one timeline row (`src/lib/lanes.ts`).
- **Ghost while dragging:** an outline where a dragged beat started, the distance moved, and Esc to put it back.

## To do

1. **Snap sound.** Play a short, quiet tick when a dragged beat snaps to the grid or to another beat's edge.
   - Where: the grip drag in `src/components/Timeline.tsx`. `snapMove` returns `snappedTo`: "edge", "grid" or null.
   - Play the tick only when that value changes, not on every pointer move.
   - Use the Web Audio API in the front end, so it doesn't go through the mixer.
   - Add an off switch, saved in localStorage.
2. **Try everything in the desktop app with real audio.** So far it has only been checked by tests and in a browser test page with mocked backend calls. Look at:
   - stretch speed on long clips;
   - chop rows, which depend on the saved sample file staying where it is;
   - the loudness meter's numbers against a known reference;
   - shared rows when copies have different volume or mute settings: a copy dragged onto a row keeps its own settings until the row header changes them.
3. **Merge PR #11** once the app checks are done.

## Checks before each commit

- `npx tsc --noEmit`
- `npx vitest run` (153 pass)
- `cd src-tauri && cargo test --lib` (243 pass)
- `cargo check` (no warnings expected)
