// Shared regeneration path for committed turns and continue.
//
// The stream handlers are the same ones the reply queue and reattached jobs
// use (createReplyHandlers), so party/main behavior cannot drift between the
// initial reply and a swipe/new-message regeneration.
import { streamContinue, streamReply, type ReplyHandlers } from "../api/sse";
import { beginGeneration, createReplyHandlers } from "./reply-runtime";
import { store } from "./store";
import { errorMessage } from "../api/errors";

async function run(
  chatId: number,
  starter: (h: ReplyHandlers) => Promise<void>,
  syncOwned = false,
): Promise<void> {
  if (store.generation.streaming) return;
  beginGeneration();
  try {
    await starter(createReplyHandlers(chatId, { syncOwned }));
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

/** Regenerate one committed tail turn; the sync stream owns its text. */
export function regenerateTurn(chatId: number, turnId: number): Promise<void> {
  if (turnId < 1) return Promise.resolve();
  return run(chatId, (h) => streamReply(chatId, "regenerate", undefined, h, turnId), true);
}

/**
 * Generate a brand-new assistant message after the tail, keeping the
 * current replies in context (the "new message" action; swiping keeps the
 * older variant-replacement behavior).
 */
export function continueTurn(chatId: number, turnId: number): Promise<void> {
  if (turnId < 1) return Promise.resolve();
  // Continue shares the main-reply pipeline, so TurnManager owns its stream.
  return run(chatId, (h) => streamContinue(chatId, turnId, h), true);
}
