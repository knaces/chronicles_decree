// Composer submission flow: quick-reply expansion, command planning, the
// connection pre-check, and the optional pre-send payload preview. The shell
// supplies only the overlay/workspace hooks, so send behavior is testable
// without the element.
import { api, ApiError } from "../api/client";
import { errorMessage } from "../api/errors";
import { planPrompt } from "./commands";
import { hasConnectionsFor, type ConnectionNeed } from "./connections";
import { debugConfig } from "./debug";
import { resolveQuickReply } from "./quick-replies";
import { store } from "./store";
import type { ReplyRuntime } from "./reply-runtime";
import type { PayloadPreview } from "../api/types";

export interface SendFlowHooks {
  /** Opens the in-chat search panel. */
  showSearch(query: string): void;
  /** Opens the missing/unselected connection guide. */
  showGuide(need: ConnectionNeed, reason: "missing" | "unselected"): void;
  /** Opens the pre-send payload preview. */
  showPreview(payload: PayloadPreview, text: string): void;
  /** Reports a non-connection error. */
  error(message: string): void;
  /** Restores the composer text after a rejected send. */
  restore(text: string): void;
}

/** Handles one composer submission. */
export async function sendPrompt(
  raw: string,
  runtime: ReplyRuntime,
  hooks: SendFlowHooks,
): Promise<void> {
  const chatId = store.activeChatId;
  const text = resolveQuickReply(raw);
  if (!chatId || !text.trim()) return;

  const plan = planPrompt(text);
  if (plan.kind === "search") {
    hooks.showSearch(plan.query);
    return;
  }

  // Only prompts that call a provider need the connection pre-check.
  const need: ConnectionNeed | null =
    plan.kind === "image" ? "image" : plan.kind === "chat" ? "chat" : null;
  const info = store.chatInfo;
  if (need === "image") {
    if (!info?.image || (info.image.image_connection ?? 0) < 1) {
      hooks.restore(raw);
      hooks.showGuide("image", (await hasConnectionsFor("image")) ? "unselected" : "missing");
      return;
    }
  } else if (need === "chat" && info && !info.connection_id) {
    hooks.restore(raw);
    hooks.showGuide("chat", (await hasConnectionsFor("chat")) ? "unselected" : "missing");
    return;
  }

  const previewable = plan.kind === "chat";
  if (!previewable || !debugConfig().showPayloadBeforeSend) {
    try {
      await runtime.execute(plan);
    } catch (err) {
      if (err instanceof ApiError && err.code === "not_configured") {
        const fallback: ConnectionNeed = need ?? "chat";
        hooks.showGuide(
          fallback,
          (await hasConnectionsFor(fallback)) ? "unselected" : "missing",
        );
        if (need === "chat") hooks.restore(raw);
        return;
      }
      hooks.error(errorMessage(err));
    }
    return;
  }

  try {
    const payload = await api.chats.previewPayload(chatId, plan.text);
    hooks.showPreview(payload, plan.text);
  } catch (err) {
    hooks.error(errorMessage(err));
    hooks.restore(raw);
  }
}
