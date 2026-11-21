// Shared regeneration path for history turns, active drafts, and continue.
//
// The stream handlers are the same ones the reply queue and reattached jobs
// use (createReplyHandlers), so party/main behavior cannot drift between the
// initial reply and a swipe/new-message regeneration.
import { streamContinue, streamDraftRegenerate, streamReply, type ReplyHandlers } from "../api/sse";
import { beginGeneration, createReplyHandlers } from "./reply-runtime";
import { store } from "./store";
import { errorMessage } from "../api/errors";

async function run(chatId: number, starter: (h: ReplyHandlers) => Promise<void>): Promise<void> {
  if (store.generation.streaming) return;
  beginGeneration(chatId);
  try {
    await starter(createReplyHandlers(chatId));
  } catch (err) {
    // onError usually ran; guarantee the UI never sticks in streaming.
    const message = errorMessage(err);
    if (store.generation.streaming) {
      store.setGeneration({ streaming: false, error: store.generation.error || message });
    }
  } finally {
    if (store.generation.streaming) store.setGeneration({ streaming: false });
  }
}

/** Regenerate one committed history turn. */
export function regenerateTurn(chatId: number, turnId: number): Promise<void> {
  if (turnId < 1) return Promise.resolve();
  return run(chatId, (h) => streamReply(chatId, "regenerate", undefined, h, turnId));
}

/** Regenerate one active transient draft. */
export function regenerateDraft(chatId: number, draftKey: string): Promise<void> {
  if (!draftKey) return Promise.resolve();
  return run(chatId, (h) => streamDraftRegenerate(chatId, draftKey, h));
}

/**
 * Generate a brand-new assistant message after the tail, keeping the
 * current replies in context (the "new message" action; swiping keeps the
 * older variant-replacement behavior).
 */
export function continueTurn(chatId: number, turnId: number): Promise<void> {
  if (turnId < 1) return Promise.resolve();
  return run(chatId, (h) => streamContinue(chatId, turnId, h));
}
