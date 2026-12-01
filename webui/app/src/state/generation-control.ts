// Composer-side cancellation: stop the active chat generation without
// touching queued image work.
import { api } from "../api/client";
import type { JobKind } from "../api/types";

const CANCEL_KINDS: ReadonlySet<JobKind> = new Set([
  "reply",
  "regenerate",
  "continue",
  "party",
]);

/** Cancels every queued/running text-generation job for one chat. */
export async function cancelActiveGeneration(chatId: number): Promise<number> {
  const { jobs } = await api.chats.jobs(chatId, "active");
  const targets = jobs.filter((job) => CANCEL_KINDS.has(job.kind));
  await Promise.all(
    targets.map((job) => api.chats.cancelJob(chatId, job.id).catch(() => undefined)),
  );
  return targets.length;
}
