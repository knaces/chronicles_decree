// Reply lifecycle announcements (P5 Phase 6, ui-foundation.md F-21). One
// observer of the derived reply phase: the composer's Stop and the stream's
// notice render the same state, and this hook is the only one that speaks it
// through the app-root announcer.
//
// Load-bearing rules:
// - The previous phase lives in a ref seeded with the mount phase, so a host
//   that mounts over a settled record (idle, error, cancelled, done-as-idle)
//   announces nothing.
// - Only lifecycle edges speak: inactive -> queued/running ("generating"),
//   queued/running -> idle ("complete"), any -> cancelled, any -> error.
//   queued <-> running is the same active state and stays silent.
// - A chat switch is a remount boundary, not an edge: the ref resets to the new
//   chat's phase instead of announcing a completion for a chat that never ran.
// - Keys include the chat and the target phase, so a repeated edge dedupes
//   while a different edge still replaces the region text.

import { useEffect, useRef } from "react";
import { announce } from "../../a11y/announcer";
import { useReplyJob } from "../state/reply-job";

const GENERATING = "Universe is generating";
const COMPLETE = "Reply complete";
const STOPPED = "Generation stopped";
const FAILED = "Generation failed";

/** The two live reply phases; neither alone is a transition. */
function isActive(phase: string): boolean {
  return phase === "queued" || phase === "running";
}

/**
 * Announces the reply job's lifecycle edges for one chat. Mounted once, beside
 * the stream host, because the host owns the document's reply projection.
 */
export function useReplyAnnouncements(chatId: number | null): void {
  const reply = useReplyJob(chatId ?? 0);
  // A structural snapshot rather than a phase alias: the reply vocabulary stays
  // declared in `state/reply-job.ts`.
  const previous = useRef<{ chatId: number | null; phase: string }>({
    chatId,
    phase: reply.phase,
  });

  useEffect(() => {
    const prior = previous.current;
    const from = prior.chatId === chatId ? prior.phase : reply.phase;
    previous.current = { chatId, phase: reply.phase };
    if (from === reply.phase) return;
    const scope = `reply:${chatId ?? 0}:${reply.phase}`;
    if (reply.phase === "cancelled" && from !== "cancelled") {
      announce(STOPPED, { key: `${scope}:stopped` });
      return;
    }
    if (reply.phase === "error" && from !== "error") {
      const detail = reply.error?.trim();
      announce(detail ? `${FAILED}: ${detail}` : FAILED, {
        key: `${scope}:failed`,
        politeness: "assertive",
      });
      return;
    }
    if (reply.phase === "idle" && isActive(from)) {
      announce(COMPLETE, { key: `${scope}:complete` });
      return;
    }
    if (isActive(reply.phase) && !isActive(from)) {
      announce(GENERATING, { key: `${scope}:generating` });
    }
  }, [chatId, reply.phase, reply.error]);
}
