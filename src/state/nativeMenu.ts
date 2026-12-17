import { isRunningInTauri } from "../lib/tauri";
import { onMenuCommand, updateMenu, type MenuItemState } from "../lib/api";
import { blockedByPrompt, COMMANDS, runCommand, type Command, type CommandId } from "./commands";
import { useDialogs } from "./dialogs";
import { useEditing } from "./editing";
import { useHistory } from "./history";
import { useLoop } from "./loop";
import { useSession } from "./session";
import { useTransport } from "./transport";

/** The native menu's own items: every custom item in `src-tauri/src/menu.rs`. */
const MENU_ITEMS: CommandId[] = [
  "add-track",
  "open",
  "save",
  "save-as",
  "export",
  "close-all",
  "undo",
  "redo",
  "delete",
  "crop",
  "repeat",
  "adjust",
  "zoom-in",
  "zoom-out",
  "fit",
  "tunes",
  "transport-panel",
  "play",
  "stop",
  "record",
  "loop",
  "loop-here",
  "go-start",
  "go-end",
];

function isCommand(id: string): id is CommandId {
  return id in COMMANDS;
}

/** A text field has focus, so editing keys belong to it. */
function editingText(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable === true;
}

function onChoose(id: string) {
  if (blockedByPrompt() || !isCommand(id)) return;
  // ⌘Z in a text field undoes the typing, not the session.
  if ((id === "undo" || id === "redo") && editingText()) {
    document.execCommand(id);
    return;
  }
  runCommand(id, "menu");
}

function stateOf(id: CommandId): MenuItemState {
  const command: Command = COMMANDS[id];
  return { id, enabled: command.enabled?.() ?? true, text: command.label?.() };
}

/**
 * Runs native menu choices, and keeps the menu showing which items apply and
 * what Undo and Redo would do. Only what changed is sent. Returns a cleanup.
 */
export function connectNativeMenu(): () => void {
  if (!isRunningInTauri()) return () => {};
  const stopListening = onMenuCommand(onChoose);

  const sent = new Map<string, string>();
  let scheduled = false;
  const sync = () => {
    scheduled = false;
    const changed = MENU_ITEMS.map(stateOf).filter((state) => {
      const key = JSON.stringify(state);
      if (sent.get(state.id) === key) return false;
      sent.set(state.id, key);
      return true;
    });
    if (changed.length > 0) {
      updateMenu(changed).catch(() => {
        // Try them all again next time.
        sent.clear();
      });
    }
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(sync);
  };
  schedule();
  const stops = [useSession, useEditing, useHistory, useTransport, useDialogs, useLoop].map((store) =>
    store.subscribe(schedule),
  );
  return () => {
    stopListening();
    stops.forEach((stop) => stop());
  };
}
