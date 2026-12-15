// Image job Regenerate adapter (flow 9; ui-composer-jobs.md C-14, P2-8/P2-9).
// The one client path behind every card Regenerate action: resolve the record
// from the store, POST the existing image route with an empty override body,
// merge the returned job into the one store, and invalidate the images query.
//
// Load-bearing rules:
// - The record must carry a chat scope and an image id (`chatId > 0`,
//   `imageId > 0`), so chatless entity images and legacy rows never POST.
// - `{}` inherits the source row's overrides on the server; the 202
//   `{image, job}` envelope's job is the only state update (no optimistic card,
//   no Retry action, no local phase).
// - Failures are logged, never swallowed and never turned into a fake card.

import { apiJSON } from "../api/http";
import { chatKeys } from "../chat/data/keys";
import { getChatQueryClient } from "../chat/data/query-client";
import { jobStore } from "./job-store";
import { isJobView } from "./job-types";

interface RegenerateReply {
  image?: unknown;
  job?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function requestRegenerate(id: string, chatId: number, imageId: number): Promise<void> {
  const reply = await apiJSON<unknown>(`/chats/${chatId}/images/${imageId}/regenerate`, {
    method: "POST",
    body: {},
  });
  const job = isRecord(reply) ? (reply as RegenerateReply).job : undefined;
  if (isJobView(job)) {
    jobStore.mergeSnapshot([job]);
  } else {
    console.warn(`jobs: regenerate for ${id} returned no job view`);
  }
  await getChatQueryClient().invalidateQueries({ queryKey: chatKeys.images(chatId) });
}

/** Card Regenerate intent: background, logged on failure, never optimistic. */
export function regenerateJob(id: string): void {
  const record = jobStore.getState().byId[id];
  if (!record || record.chatId === null || record.chatId <= 0) return;
  const imageId = record.imageId;
  if (imageId === undefined || imageId <= 0) return;
  void requestRegenerate(id, record.chatId, imageId).catch((error: unknown) => {
    console.warn(`jobs: regenerate failed for ${id}`, error);
  });
}
