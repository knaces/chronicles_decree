// Display helpers for the active server-side generation jobs shown in the
// queue panel. Pure so they stay testable without a DOM.
import type { JobView } from "../api/types";

/** Short leading label for a queue row ("image", "regenerate", "reply"). */
export function jobKindLabel(job: JobView): string {
  if (job.kind === "image") return "image";
  return job.operation && job.operation !== job.kind ? job.operation : job.kind;
}

/**
 * One-line state label: the state (running renders as "generating", matching
 * party rows), its queue position while queued, and member attribution.
 */
export function jobStateLabel(job: JobView): string {
  const parts = [job.state === "running" ? "generating" : job.state];
  if (job.state === "queued" && job.queue_position) parts.push(`#${job.queue_position}`);
  if (job.member > 0) parts.push(`member ${job.member}`);
  return parts.join(" ");
}

/** Rows the queue panel can cancel (terminal states are not shown). */
export function isCancellableJob(job: JobView): boolean {
  return job.state === "queued" || job.state === "running";
}
