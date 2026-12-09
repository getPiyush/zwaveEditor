import type { CommandError as CommandErrorData } from "../bindings/CommandError";
import type { ErrorKind } from "../bindings/ErrorKind";

/**
 * A command that failed: what kind of failure (see `ErrorKind` in Rust's
 * `error.rs`), and the message to show. An `Error`, so `err.message` reads
 * as it always did.
 */
export class CommandError extends Error {
  readonly kind: ErrorKind;

  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.name = "CommandError";
    this.kind = kind;
  }
}

export function isErrorData(value: unknown): value is CommandErrorData {
  return typeof value === "object" && value !== null && "kind" in value && "message" in value;
}

/** The kind of a failure, if it came from a command. */
export function errorKind(err: unknown): ErrorKind | null {
  return err instanceof CommandError ? err.kind : null;
}
