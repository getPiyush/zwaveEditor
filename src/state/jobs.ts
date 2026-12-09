import { create } from "zustand";

import { cancelJob as cancelInRust, onJobProgress } from "../lib/api";
import { errorKind } from "../lib/errors";

/** A long command in flight that the user can see and cancel. */
export interface Job {
  id: number;
  label: string;
  /** Fraction done, or null until the command first reports (shown as busy). */
  fraction: number | null;
  cancelling: boolean;
}

export const useJobs = create<{ jobs: Job[] }>(() => ({ jobs: [] }));

/** Jobs quicker than this never appear, so a fast import doesn't flash a bar. */
const SHOW_AFTER_MS = 300;

let nextId = 0;

function update(id: number, changes: Partial<Job>) {
  useJobs.setState({ jobs: useJobs.getState().jobs.map((job) => (job.id === id ? { ...job, ...changes } : job)) });
}

/**
 * Runs a long command as a job the user can watch and cancel. `work` gets the
 * job's id to pass to the command. The job shows once it has run for a moment
 * and goes when the command ends. A cancelled command rejects with "cancelled"
 * (see `isCancelled`).
 */
export async function runJob<T>(label: string, work: (job: number) => Promise<T>): Promise<T> {
  const id = (nextId += 1);
  // Progress may arrive before the job is shown; keep it for when it is.
  let fraction: number | null = null;
  progressSinks.set(id, (f) => {
    fraction = f;
    update(id, { fraction: f });
  });
  const timer = setTimeout(() => {
    useJobs.setState({ jobs: [...useJobs.getState().jobs, { id, label, fraction, cancelling: false }] });
  }, SHOW_AFTER_MS);
  try {
    return await work(id);
  } finally {
    clearTimeout(timer);
    progressSinks.delete(id);
    useJobs.setState({ jobs: useJobs.getState().jobs.filter((job) => job.id !== id) });
  }
}

/** Asks a job to stop; it ends at its next check, having changed nothing. */
export function cancelJob(id: number) {
  update(id, { cancelling: true });
  void cancelInRust(id).catch(() => {});
}

/** Whether an error is a cancellation the user asked for, not a failure to report. */
export function isCancelled(err: unknown): boolean {
  return errorKind(err) === "cancelled" || err === "cancelled";
}

const progressSinks = new Map<number, (fraction: number) => void>();

/** Routes the backend's progress reports to their jobs. Returns a cleanup. */
export function listenForJobProgress(): () => void {
  return onJobProgress((job, fraction) => progressSinks.get(job)?.(fraction));
}
