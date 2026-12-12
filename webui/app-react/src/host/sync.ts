// Cross-window sync channel (ui-host.md 9.2 / ui-state-store.md 14). One
// transport instance, one subscription, one sourceId per window.
//
// The receiver never trusts a payload value: it reads the address fields
// (uiId, namespace, key, scope) and re-reads the row over REST. The message is
// a change notice, not a state transfer.

export const CHANNEL_PREFIX = "chronicles-decree";

export function channelName(uiId: string): string {
  return `${CHANNEL_PREFIX}.${uiId}`;
}

export type HostMessage =
  | {
      type: "UI_STATE_CHANGED";
      uiId: string;
      namespace: string;
      key: string;
      scope: string;
      revision: number;
      sourceId: string;
    }
  | { type: "POPOUT_OPENED"; uiId: string; key: string; sourceId: string }
  | { type: "POPOUT_CLOSED"; uiId: string; key: string; sourceId: string }
  | { type: "POPOUT_CLOSE_REQUEST"; uiId: string; key: string; sourceId: string };

export function newSourceId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `src-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export interface HostChannel {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

function isHostMessage(value: unknown): value is HostMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  if (typeof message.uiId !== "string" || typeof message.sourceId !== "string") return false;
  switch (message.type) {
    case "UI_STATE_CHANGED":
      return (
        typeof message.namespace === "string" &&
        typeof message.key === "string" &&
        typeof message.scope === "string" &&
        typeof message.revision === "number"
      );
    case "POPOUT_OPENED":
    case "POPOUT_CLOSED":
    case "POPOUT_CLOSE_REQUEST":
      return typeof message.key === "string";
    default:
      return false;
  }
}

function createInertChannel(): HostChannel {
  // No BroadcastChannel (node, old browser): importing the module must never
  // throw, and a single window needs no cross-window delivery.
  return { onmessage: null, postMessage: () => {}, close: () => {} };
}

function defaultCreateChannel(name: string): HostChannel {
  if (typeof BroadcastChannel !== "function") return createInertChannel();
  const channel = new BroadcastChannel(name);
  const adapter: HostChannel = {
    onmessage: null,
    postMessage: (message) => channel.postMessage(message),
    close: () => {
      adapter.onmessage = null;
      channel.close();
    },
  };
  channel.addEventListener("message", (event) => {
    adapter.onmessage?.({ data: event.data as unknown });
  });
  return adapter;
}

export class HostSync {
  readonly uiId: string;
  readonly sourceId: string;

  private readonly channel: HostChannel;
  private readonly handlers = new Set<(message: HostMessage) => void>();
  private disposed = false;

  constructor(opts: {
    uiId: string;
    sourceId?: string;
    createChannel?: (name: string) => HostChannel;
  }) {
    this.uiId = opts.uiId;
    this.sourceId = opts.sourceId ?? newSourceId();
    this.channel = (opts.createChannel ?? defaultCreateChannel)(channelName(opts.uiId));
    this.channel.onmessage = (event) => {
      this.receive(event.data);
    };
  }

  subscribe(handler: (message: HostMessage) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  publishStateChanged(row: { namespace: string; key: string; scope: string; revision: number }): void {
    this.post({ type: "UI_STATE_CHANGED", ...this.envelope(), ...row });
  }

  publishPopoutOpened(key: string): void {
    this.post({ type: "POPOUT_OPENED", ...this.envelope(), key });
  }

  publishPopoutClosed(key: string): void {
    this.post({ type: "POPOUT_CLOSED", ...this.envelope(), key });
  }

  publishPopoutCloseRequest(key: string): void {
    this.post({ type: "POPOUT_CLOSE_REQUEST", ...this.envelope(), key });
  }

  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.handlers.clear();
    this.channel.onmessage = null;
    this.channel.close();
  }

  private envelope(): { uiId: string; sourceId: string } {
    return { uiId: this.uiId, sourceId: this.sourceId };
  }

  private post(message: HostMessage): void {
    if (this.disposed) return;
    this.channel.postMessage(message);
  }

  private receive(data: unknown): void {
    if (this.disposed || !isHostMessage(data)) return;
    // Own echo and foreign UI traffic are dropped before any handler runs.
    if (data.uiId !== this.uiId || data.sourceId === this.sourceId) return;
    for (const handler of [...this.handlers]) handler(data);
  }
}
