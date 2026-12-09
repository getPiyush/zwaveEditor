import { useHistory } from "../state/history";
import { cancelJob, useJobs, type Job } from "../state/jobs";
import { dismiss, useToasts, type Toast } from "../state/toasts";

/** Long jobs and toasts, stacked at the bottom right: jobs first, then toasts, newest last. */
export function Toaster() {
  const jobs = useJobs((s) => s.jobs);
  const toasts = useToasts((s) => s.toasts);
  if (jobs.length === 0 && toasts.length === 0) return null;
  return (
    <div className="toaster" role="region" aria-label="Notifications">
      {jobs.map((job) => (
        <JobCard key={`job-${job.id}`} job={job} />
      ))}
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

/** A long job: what it is, how far it has got, and Cancel. */
function JobCard({ job }: { job: Job }) {
  const percent = job.fraction === null ? null : Math.round(job.fraction * 100);
  return (
    <div className="toast toast--job" role="status" aria-live="polite">
      <div className="job">
        <span className="toast__message">
          {job.cancelling ? `${job.label} · cancelling…` : `${job.label}…`}
          {percent !== null && !job.cancelling && <span className="job__percent"> {percent}%</span>}
        </span>
        <div
          className={`job__bar${percent === null ? " job__bar--busy" : ""}`}
          role="progressbar"
          aria-label={job.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
        >
          <div className="job__fill" style={percent === null ? undefined : { width: `${percent}%` }} />
        </div>
      </div>
      <button
        type="button"
        className="toast__action"
        onClick={() => cancelJob(job.id)}
        disabled={job.cancelling}
      >
        Cancel
      </button>
    </div>
  );
}

function ToastCard({ toast }: { toast: Toast }) {
  const { action } = toast;
  const latest = useHistory((s) => s.undo[s.undo.length - 1]);
  // An undo action only makes sense while its step is still the one ⌘Z would undo.
  const showAction = action && (action.entry === undefined || action.entry === latest);

  return (
    <div
      className={`toast toast--${toast.kind}`}
      role={toast.kind === "error" ? "alert" : "status"}
      aria-live={toast.kind === "error" ? "assertive" : "polite"}
    >
      <span className="toast__message">{toast.message}</span>
      {showAction && (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            dismiss(toast.id);
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
      <button type="button" className="toast__close" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
