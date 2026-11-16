// Shared regeneration path for history turns and active drafts.
import { streamDraftRegenerate, streamContinue, streamReply, type ReplyHandlers } from "../api/sse";
import { store } from "./store";
import { sync } from "./sync";

function handlers(chatId: number, label: number): ReplyHandlers {
  return {
    onDelta: (chunk) => {
      store.setGeneration({ buffer: store.generation.buffer + chunk });
    },
    onReasoning: (chunk) => {
      store.setGeneration({ reasoning: (store.generation.reasoning ?? "") + chunk });
    },
    onDone: async (text) => {
      store.setGeneration({ streaming: false, buffer: text });
      await Promise.all([store.refreshTurns(), store.refreshDrafts()]);
      sync.post({ type: "DRAFT_UPDATE", chatId, payload: { turnId: label } });
    },
    onPartyStart: (partyMember) => {
      store.setPartyJob({
        member: partyMember,
        name: store.memberName(partyMember),
        state: "generating",
        text: "",
      });
    },
    onPartyDelta: (chunk, partyMember) => {
      const current = store.partyJobs[partyMember];
      store.setPartyJob({
        member: partyMember,
        name: current?.name ?? store.memberName(partyMember),
        state: "generating",
        text: (current?.text ?? "") + chunk,
      });
    },
    onPartyReasoning: (chunk, partyMember) => {
      const current = store.partyJobs[partyMember];
      store.setPartyJob({
        member: partyMember,
        name: current?.name ?? store.memberName(partyMember),
        state: "generating",
        text: current?.text ?? "",
        reasoning: (current?.reasoning ?? "") + chunk,
      });
    },
    onPartyDone: async (text, _swipe, partyMember) => {
      store.setPartyJob({ member: partyMember, name: store.memberName(partyMember), state: "done", text });
      await Promise.all([store.refreshTurns(), store.refreshDrafts(), store.refreshParty()]);
    },
    onPartyError: (message, partyMember) => {
      store.setPartyJob({
        member: partyMember,
        name: store.memberName(partyMember),
        state: "error",
        text: store.partyJobs[partyMember]?.text ?? "",
        error: message,
      });
    },
    onError: (message) => {
      store.setGeneration({ streaming: false, error: message });
    },
  };
}

async function run(chatId: number, label: number, starter: (h: ReplyHandlers) => Promise<void>): Promise<void> {
  if (store.generation.streaming) return;
  store.setGeneration({ streaming: true, buffer: "", reasoning: "", error: "" });
  sync.post({ type: "GENERATION_START", chatId });
  try {
    await starter(handlers(chatId, label));
  } finally {
    if (store.generation.streaming) store.setGeneration({ streaming: false });
  }
}

/** Regenerate one committed history turn. */
export function regenerateTurn(chatId: number, turnId: number): Promise<void> {
  if (turnId < 1) return Promise.resolve();
  return run(chatId, turnId, (h) => streamReply(chatId, "regenerate", undefined, h, turnId));
}

/** Regenerate one active transient draft. */
export function regenerateDraft(chatId: number, draftKey: string): Promise<void> {
  if (!draftKey) return Promise.resolve();
  return run(chatId, 0, (h) => streamDraftRegenerate(chatId, draftKey, h));
}

/**
 * Generate a brand-new assistant message after the tail, keeping the
 * current replies in context (the "new message" action; swiping keeps the
 * older variant-replacement behavior).
 */
export function continueTurn(chatId: number, turnId: number): Promise<void> {
  if (turnId < 1) return Promise.resolve();
  return run(chatId, turnId, (h) => streamContinue(chatId, turnId, h));
}
