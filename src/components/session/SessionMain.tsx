import { openBeatGenerator, openNewPattern, openPatternFor, useBeatSettings } from "../../state/beat";
import { show } from "../../state/dialogs";
import {
  clearPickedBeats,
  deleteTrack,
  pickBeat,
  resetArrowSelect,
  setActiveClipId,
  setSelection,
  useEditing,
} from "../../state/editing";
import {
  browseForFiles,
  addMarkerAtPlayhead,
  changeMarker,
  changeTrack,
  duplicateBeat,
  moveTracks,
  openStem,
  removeMarker,
  renameTrack,
  setPatternLength,
  orderTracks,
  changeTracks,
  useDuration,
  useSession,
} from "../../state/session";
import { moveLoop, setLoop, toggleLoop, useLoop } from "../../state/loop";
import { playhead, seek, useTransport } from "../../state/transport";
import { changeView, setFollowPlayhead, setHoverTime, useView } from "../../state/view";
import { EmptySession } from "../EmptySession";
import { SessionMinimap } from "../SessionMinimap";
import { Timeline } from "../Timeline";

// Stable handlers, so the timeline's props only change when its data does.
const openStemTrack = (clipId: number) => void openStem(clipId);
const NO_PICKS: number[] = [];
const addMarker = () => void addMarkerAtPlayhead();
const duplicateBeatTrack = (clipId: number) => void duplicateBeat(clipId);
const browse = () => void browseForFiles();
const record = () => show("recording");

/** Clicking the timeline stops following the playhead and starts arrow selection afresh. */
function onTimelinePointerDown() {
  setFollowPlayhead(false);
  resetArrowSelect();
}

/** The timeline and minimap, or the empty screen when there are no tracks. */
export function SessionMain() {
  const tracks = useSession((s) => s.tracks);
  const patterns = useSession((s) => s.patterns);
  const mixingStem = useSession((s) => s.mixingStem);
  const isDragging = useSession((s) => s.isDragging);
  const importing = useSession((s) => s.importing);
  const duration = useDuration();
  const beat = useBeatSettings();
  const view = useView((s) => s.view);
  const tuneDrop = useView((s) => s.tuneDrop);
  const selection = useEditing((s) => s.selection);
  const activeClipId = useEditing((s) => s.activeClipId);
  const pickedBeats = useEditing((s) => s.pickedBeats);
  const markers = useSession((s) => s.markers);
  const transport = useTransport((s) => s.state);
  const loop = useLoop();

  if (tracks.length === 0) {
    return (
      <EmptySession
        onRecord={record}
        onAddFiles={browse}
        canRecord={transport.ready && !transport.playing}
        isDragging={isDragging}
        isImporting={importing !== null}
        importingName={importing}
        onNewPattern={beat ? openNewPattern : undefined}
        onTemplates={beat ? () => show("templates") : undefined}
      />
    );
  }

  return (
    <>
      <div className="session__timeline" onPointerDownCapture={onTimelinePointerDown}>
        <Timeline
          tracks={tracks}
          view={view}
          duration={duration}
          playhead={playhead}
          onViewChange={changeView}
          onSeek={seek}
          onTrackChange={changeTrack}
          onTracksChange={changeTracks}
          onTrackRemove={deleteTrack}
          onTrackRename={renameTrack}
          onHoverTimeChange={setHoverTime}
          selection={selection}
          onSelectionChange={setSelection}
          activeClipId={activeClipId}
          onActiveTrackChange={setActiveClipId}
          tuneDrop={tuneDrop}
          beat={beat}
          onTrackEditPattern={beat ? openPatternFor : undefined}
          patterns={patterns}
          onPatternLength={beat ? setPatternLength : undefined}
          onTrackDuplicateBeat={beat ? duplicateBeatTrack : undefined}
          onTrackGenerateBeat={beat ? openBeatGenerator : undefined}
          onTrackOpenStem={mixingStem ? undefined : openStemTrack}
          onTrackOrder={orderTracks}
          onMoveTracks={moveTracks}
          pickedBeats={beat ? pickedBeats : NO_PICKS}
          onPickBeat={pickBeat}
          onClearPicked={clearPickedBeats}
          markers={markers}
          onMarkerAdd={addMarker}
          onMarkerChange={changeMarker}
          onMarkerRemove={removeMarker}
          loop={loop.region}
          loopEnabled={loop.enabled}
          onLoopChange={setLoop}
          onLoopMove={moveLoop}
          onLoopToggle={toggleLoop}
        />
      </div>

      <SessionMinimap tracks={tracks} view={view} duration={duration} onViewChange={changeView} />
    </>
  );
}
