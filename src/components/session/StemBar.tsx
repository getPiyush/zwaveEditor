import { Fragment } from "react";

import { leaveStems, useSession, useStemTrailNames } from "../../state/session";

/** Where you are inside stems, with the way back up. Nothing at the session's top level. */
export function StemBar() {
  const trail = useStemTrailNames();
  const mixingStem = useSession((s) => s.mixingStem);
  const empty = useSession((s) => s.tracks.length === 0);
  if (trail.length === 0) return null;

  const leave = (depth: number) => void leaveStems(depth);

  return (
    <nav className="stembar" aria-label="Stems opened">
      <button
        type="button"
        className="stembar__back"
        onClick={() => leave(trail.length - 1)}
        disabled={mixingStem}
        title="Back up one level; the stem is mixed again if its tracks changed"
      >
        ← Back
      </button>
      <button type="button" className="stembar__crumb" onClick={() => leave(0)} disabled={mixingStem}>
        Session
      </button>
      {trail.map((name, index) => (
        <Fragment key={index}>
          <span className="stembar__sep" aria-hidden="true">
            ›
          </span>
          {index === trail.length - 1 ? (
            <strong className="stembar__current">⧉ {name}</strong>
          ) : (
            <button
              type="button"
              className="stembar__crumb"
              onClick={() => leave(index + 1)}
              disabled={mixingStem}
            >
              {name}
            </button>
          )}
        </Fragment>
      ))}
      <span className="stembar__note">
        {mixingStem
          ? "Mixing the stem…"
          : empty
            ? "This stem is empty; going back removes it."
            : "Inside a stem: going back mixes your changes into it."}
      </span>
    </nav>
  );
}
