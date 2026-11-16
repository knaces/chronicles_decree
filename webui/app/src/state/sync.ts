// Cross-window / cross-tab sync via BroadcastChannel (spec: explicit
// event schema + REST verify by id).
import { logLine } from "./log";

export interface SyncMessage {
  type:
    | "TURN_UPDATE"
    | "GENERATION_START"
    | "GENERATION_DELTA"
    | "GENERATION_DONE"
    | "GENERATION_ERROR"
    | "DRAFT_UPDATE"
    | "DRAFT_COMMIT"
    | "CONNECTIONS_CHANGED"
    | "CHARACTERS_CHANGED"
    | "CHAT_SETTINGS_CHANGED"
    | "SEND_PROMPT"
    | "PARTY_WINDOW_CLOSED"
    | "MEDIA_WINDOW_CLOSED"
    | "STATUS";
  chatId?: number;
  eventId?: number;
  payload?: unknown;
}

type Handler = (msg: SyncMessage) => void;

export class Sync {
  private channel: BroadcastChannel | null =
    typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("chronicles-decree") : null;
  private handlers = new Set<Handler>();

  constructor() {
    this.channel?.addEventListener("message", (ev: MessageEvent<SyncMessage>) => {
      logLine("debug", "sync", `← ${ev.data?.type ?? "?"}${ev.data?.chatId ? ` chat ${ev.data.chatId}` : ""}`, ev.data?.chatId);
      for (const h of this.handlers) h(ev.data);
    });
  }

  on(cb: Handler): () => void {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }

  post(msg: SyncMessage): void {
    logLine("debug", "sync", `→ ${msg.type}${msg.chatId ? ` chat ${msg.chatId}` : ""}`, msg.chatId);
    this.channel?.postMessage(msg);
  }
}

export const sync = new Sync();