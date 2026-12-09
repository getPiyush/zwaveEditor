import { BeatOverlays } from "./components/BeatOverlays";
import { SessionScreen } from "./components/SessionScreen";
import { Toaster } from "./components/Toaster";
import { AppServices } from "./state/setup";

/**
 * The app. Its state lives in the stores under `src/state`; `AppServices`
 * keeps them in step with the engine and with each other.
 */
export default function App() {
  return (
    <>
      <AppServices />
      <SessionScreen />
      <BeatOverlays />
      <Toaster />
    </>
  );
}
