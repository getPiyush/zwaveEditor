import { useEditing } from "./editing";
import { useSession } from "./session";
import { pause, play, seek, useTransport } from "./transport";
import { setFollowPlayhead } from "./view";

/** Space: plays or pauses. With a range selected, plays just that range from its top. */
export function togglePlay() {
  if (useTransport.getState().state.playing) {
    pause();
    return;
  }
  setFollowPlayhead(true);
  const { selection } = useEditing.getState();
  const track = selection && useSession.getState().tracks.find((t) => t.clip.id === selection.clipId);
  if (selection && track && selection.end > selection.start) {
    seek(track.offset + selection.start);
    play(track.offset + selection.end);
    return;
  }
  play();
}

/** Stops and goes back to the start. */
export function stopPlayback() {
  pause();
  seek(0);
}
