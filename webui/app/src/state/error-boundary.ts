// One shell-level fault reporter: listens for uncaught errors and rejected
// promises, logs them to the client terminal, and hands the last fault to the
// shell banner. The app stays mounted so the rest of the view remains usable.
import { logLine } from "./log";

export interface ShellFault {
  message: string;
  source: string;
  stack?: string;
  at: number;
}

const DEDUPE_MS = 4000;
let lastKey = "";
let lastAt = 0;

/**
 * Installs the boundary and returns an uninstall function. Errors are deduped
 * for a short window so a render loop cannot flood the terminal or banner.
 */
export function installErrorBoundary(onFault: (fault: ShellFault) => void): () => void {
  const report = (reason: unknown, source: string, fallback: string): void => {
    const err = reason instanceof Error ? reason : null;
    const message = (err?.message || fallback || String(reason ?? "")).trim() || "unknown error";
    // ResizeObserver reports its scheduling warning as an uncaught error. It is
    // a benign browser-loop notification, not an application fault.
    if (
      message.includes("ResizeObserver loop completed with undelivered notifications") ||
      message.includes("ResizeObserver loop limit exceeded")
    ) {
      return;
    }
    const key = `${source}|${message}`;
    const now = Date.now();
    if (key === lastKey && now - lastAt < DEDUPE_MS) return;
    lastKey = key;
    lastAt = now;
    logLine("error", "app", `${source}: ${message}`);
    onFault({ message, source, stack: err?.stack, at: now });
  };
  const onError = (event: ErrorEvent): void => {
    // Cross-origin/extension failures have no useful stack; keep only errors
    // that came from this document's modules (an empty filename is a runtime
    // error we can still report).
    if (event.filename && location.origin !== "null" && !event.filename.startsWith(location.origin)) {
      return;
    }
    report(event.error, event.filename || "window", event.message);
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    report(event.reason, "promise", "");
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
