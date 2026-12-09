import { useShortcuts } from "../state/shortcuts";
import { EditBar } from "./session/EditBar";
import { SessionDialogs } from "./session/SessionDialogs";
import { SessionHeader } from "./session/SessionHeader";
import { SessionMain } from "./session/SessionMain";
import { SessionErrors, SessionTransport } from "./session/SessionTransport";
import { StatusBar } from "./session/StatusBar";
import { StemBar } from "./session/StemBar";

/**
 * The session screen. It only lays things out: each part reads what it needs
 * from the stores in `src/state`, so a change re-renders the parts that show
 * it and nothing else.
 */
export function SessionScreen() {
  useShortcuts();
  return (
    <div className="session">
      <SessionHeader />
      <StemBar />
      <SessionErrors />
      <SessionTransport />
      <EditBar />
      <SessionMain />
      <StatusBar />
      <SessionDialogs />
    </div>
  );
}
