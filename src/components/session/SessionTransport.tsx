import { runCommand } from "../../state/commands";
import { hide, show, useDialogs } from "../../state/dialogs";
import { useLoop } from "../../state/loop";
import { stopPlayback, togglePlay } from "../../state/playback";
import { useDuration } from "../../state/session";
import { playhead, useTransport } from "../../state/transport";
import { fitAll, zoomBy } from "../../state/view";
import { TransportBar } from "../TransportBar";

/** The transport and zoom panels the menu opens under the header. */
export function SessionTransport() {
  const state = useTransport((s) => s.state);
  const duration = useDuration();
  const transportPanel = useDialogs((s) => s.transportPanel);
  const zoomPanel = useDialogs((s) => s.zoomPanel);
  const looping = useLoop((s) => s.enabled);

  return (
    <>
      <TransportBar
        state={state}
        playhead={playhead}
        duration={duration}
        onPlayPause={togglePlay}
        onStop={stopPlayback}
        onRecord={() => show("recording")}
        looping={looping}
        onLoop={() => void runCommand("loop", "keys")}
        onZoomIn={() => zoomBy(0.5)}
        onZoomOut={() => zoomBy(2)}
        onFit={fitAll}
        showTransport={transportPanel}
        showZoom={zoomPanel}
        onCloseTransport={() => hide("transportPanel")}
        onCloseZoom={() => hide("zoomPanel")}
      />
      {/* With the transport panel closed, its errors still need somewhere to show. */}
      {state.error && !transportPanel && <p className="session__error">{state.error}</p>}
    </>
  );
}
