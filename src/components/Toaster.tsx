import { useHistory } from "../state/history";
import { dismiss, useToasts, type Toast } from "../state/toasts";

/** The toasts, stacked at the bottom right, newest last. */
export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="toaster" role="region" aria-label="Notifications">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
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
