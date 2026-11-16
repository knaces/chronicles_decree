// Cross-window / cross-tab sync via BroadcastChannel (spec: explicit
// event schema + REST verify by id).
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
      for (const h of this.handlers) h(ev.data);
    });
  }

  on(cb: Handler): () => void {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }

  post(msg: SyncMessage): void {
    this.channel?.postMessage(msg);
  }
}

export const sync = new Sync();