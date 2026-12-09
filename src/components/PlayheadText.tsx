import { formatTime } from "../lib/format";
import { usePlayhead, type Playhead } from "../lib/playhead";

interface Props {
  playhead: Playhead;
  /** Turns the position in seconds into text; defaults to `formatTime`. */
  format?: (seconds: number) => string;
}

/** The playhead as text. Only this re-renders as it moves, not its parent. */
export function PlayheadText({ playhead, format = formatTime }: Props) {
  return <>{format(usePlayhead(playhead))}</>;
}
