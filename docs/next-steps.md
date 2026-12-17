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
- **Snap sound:** a quiet tick when a dragged beat snaps to the grid or onto another beat's edge, made with Web Audio in the front end (`src/lib/snapTick.ts`). It plays only when the snap changes. An edge snap is pitched higher than a grid snap. The 🔉 switch beside Snap turns it off, and the choice is saved in localStorage.
- **Ghost while dragging:** an outline where a dragged beat started, the distance moved, and Esc to put it back.

## To do

1. **Try everything in the desktop app with real audio.** So far it has only been checked by tests and in a browser test page with mocked backend calls. Look at:
   - stretch speed on long clips;
   - chop rows, which depend on the saved sample file staying where it is;
   - the loudness meter's numbers against a known reference;
   - the snap tick's loudness and pitch over real music (`src/lib/snapTick.ts`);
   - shared rows when copies have different volume or mute settings: a copy dragged onto a row keeps its own settings until the row header changes them.
2. **Merge PR #11** once the app checks are done.

## Checks before each commit

- `npx tsc --noEmit`
- `npx vitest run` (156 pass)
- `cd src-tauri && cargo test --lib` (243 pass)
- `cargo check` (no warnings expected)
