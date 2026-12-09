import { hide, show, useDialogs } from "../../state/dialogs";
import { stopPlayback, togglePlay } from "../../state/playback";
import { useDuration, useSession } from "../../state/session";
import { playhead, useTransport } from "../../state/transport";
import { fitAll, zoomBy } from "../../state/view";
import { TransportBar } from "../TransportBar";

/** The session's and the save dialog's errors, one line each. */
export function SessionErrors() {
  const error = useSession((s) => s.error);
  const saveError = useDialogs((s) => s.saveError);
  return (
    <>
      {error && <p className="session__error">{error}</p>}
      {saveError && <p className="session__error">{saveError}</p>}
    </>
  );
}

/** The transport and zoom panels the menu opens under the header. */
export function SessionTransport() {
  const state = useTransport((s) => s.state);
  const duration = useDuration();
  const transportPanel = useDialogs((s) => s.transportPanel);
  const zoomPanel = useDialogs((s) => s.zoomPanel);

  return (
    <>
      <TransportBar
        state={state}
        playhead={playhead}
        duration={duration}
        onPlayPause={togglePlay}
        onStop={stopPlayback}
        onRecord={() => show("recording")}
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
