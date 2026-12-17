import { useMemo, useState } from "react";

import { NOTE_NAMES, type Key } from "../lib/chords";
import { sectionColor } from "../lib/markers";
import { GENRES, planTemplate, templateLength, type Genre } from "../lib/templates";

interface Props {
  /** Whether the session already has tracks, which the template goes after. */
  hasTracks: boolean;
  onCreate: (genre: Genre, key: Key) => Promise<void>;
  onClose: () => void;
}

/** Picks a genre and a key, and starts a song from that template. */
export function TemplateDialog({ hasTracks, onCreate, onClose }: Props) {
  const [chosen, setChosen] = useState<Genre>(GENRES[0]);
  const [key, setKey] = useState<Key>(GENRES[0].key);
  const [busy, setBusy] = useState(false);
  const plan = useMemo(() => planTemplate(chosen, key), [chosen, key]);

  const choose = (g: Genre) => {
    setChosen(g);
    setKey(g.key);
  };

  const create = async () => {
    setBusy(true);
    try {
      await onCreate(chosen, key);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal__backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal__content templates" role="dialog" aria-label="Start from a genre template">
        <div className="modal__header">
          <h2>Start from a template</h2>
          <button className="modal__close" onClick={onClose} aria-label="Close" disabled={busy}>
            ×
          </button>
        </div>

        <div className="templates__genres" role="radiogroup" aria-label="Genre">
          {GENRES.map((g) => (
            <button
              key={g.id}
              type="button"
              role="radio"
              aria-checked={g.id === chosen.id}
              className={`templates__genre${g.id === chosen.id ? " templates__genre--on" : ""}`}
              onClick={() => choose(g)}
            >
              <span className="templates__name">{g.label}</span>
              <span className="templates__meta">
                {g.bpm} BPM · {templateLength(g)}
              </span>
              <span className="templates__blurb">{g.blurb}</span>
            </button>
          ))}
        </div>

        <div className="templates__options">
          <label className="templates__field">
            Key
            <select
              value={key.root}
              onChange={(event) => setKey({ ...key, root: Number(event.target.value) })}
              aria-label="Key"
            >
              {NOTE_NAMES.map((name, root) => (
                <option key={name} value={root}>
                  {name}
                </option>
              ))}
            </select>
            <select
              value={key.minor ? "minor" : "major"}
              onChange={(event) => setKey({ ...key, minor: event.target.value === "minor" })}
              aria-label="Major or minor"
            >
              <option value="minor">minor</option>
              <option value="major">major</option>
            </select>
          </label>
          <span className="templates__progression" title="The chords, as numerals of the key">
            Chords: {chosen.progression}
          </span>
        </div>

        <div className="templates__song" aria-label="The song's sections">
          {chosen.sections.map((section, i) => (
            <span
              key={i}
              className="templates__section"
              style={{ flexGrow: section.bars, borderColor: sectionColor(section.name), background: `${sectionColor(section.name)}22` }}
              title={`${section.name}: ${section.bars} bars`}
            >
              {section.name}
              <small>{section.bars}</small>
            </span>
          ))}
        </div>

        <ul className="templates__parts">
          {plan.parts.map((part) => (
            <li key={part.name}>
              <strong>{part.name}</strong>
              <span>
                {part.pattern.sections ? part.plays.join(", ") : "throughout"}
              </span>
            </li>
          ))}
          {plan.transitions.length > 0 && (
            <li>
              <strong>Risers</strong>
              <span>into every drop</span>
            </li>
          )}
        </ul>

        <p className="templates__note">
          {hasTracks
            ? "It goes after what is already in the session, with its own section markers, and the session moves to its tempo."
            : "Each part is a pattern you can open and change; the session moves to its tempo."}{" "}
          It all undoes in one step.
        </p>

        <div className="modal__footer">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" onClick={() => void create()} disabled={busy}>
            {busy ? "Rendering…" : `Create ${chosen.label} song`}
          </button>
        </div>
      </div>
    </div>
  );
}
