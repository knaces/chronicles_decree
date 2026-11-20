import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { toast } from "../state/toast";
import { connections, connectionsFor } from "../state/connections";
import type { Connection } from "../api/types";
import "./ui-select";
import type { SelectChangeDetail, SelectOption } from "./ui-select";

type ImageKey = "image_connection" | "image_text_connection";

// Quick connection switching for the activity rail: chat, image, and image
// text connections in one place. Chat is the real session setting; the image
// selectors write sparse chat overrides ("inherit" clears the key).
export class ChatConnection extends LitElement {
  static properties = {
    _connections: { state: true },
    _connectionId: { state: true },
    _imageId: { state: true },
    _imageTextId: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 6px;
        width: 100%;
        min-width: 0;
        flex: 0 0 auto;
      }
      .row {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .row-label {
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
        display: flex;
        justify-content: space-between;
        gap: 6px;
      }
      .row-label .kind {
        text-transform: none;
        letter-spacing: 0;
        opacity: 0.8;
      }
      ui-select {
        display: block;
        width: 100%;
        font-size: 12px;
      }
      button.setup {
        width: 100%;
        font-size: 12px;
        border-color: var(--accent);
        color: var(--accent);
      }
    `,
  ];

  declare _connections: Connection[];
  declare _connectionId: string;
  declare _imageId: string;
  declare _imageTextId: string;
  private unsubscribe?: () => void;
  private unsubscribeConnections?: () => void;
  private loadedChat: number | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this._connections = [];
    this._connectionId = "0";
    this._imageId = "inherit";
    this._imageTextId = "inherit";
    this.unsubscribe = store.subscribe(() => {
      if (store.activeChatId !== this.loadedChat) {
        this.loadedChat = store.activeChatId;
        void this.loadConnection();
      } else {
        this.syncFromStore();
      }
    });
    this.unsubscribeConnections = connections.subscribe((list) => {
      this._connections = list;
      this.syncFromStore();
    });
    void this.loadConnection();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeConnections?.();
    super.disconnectedCallback();
  }

  /** Effective ids from the chat session; overrides render as explicit. */
  private syncFromStore(): void {
    const info = store.chatInfo;
    this._connectionId = String(info?.connection_id ?? 0);
    this._imageId = this.overrideValue("image_connection");
    this._imageTextId = this.overrideValue("image_text_connection");
  }

  private overrideValue(key: ImageKey): string {
    const overrides = store.chatInfo?.image_overrides as Record<string, unknown> | undefined;
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) {
      return String(Number(overrides[key]) || 0);
    }
    return "inherit";
  }

  private inheritedValue(key: ImageKey): number {
    const inherited = store.chatInfo?.image_inherited as Record<string, unknown> | undefined;
    return Number(inherited?.[key]) || 0;
  }

  /** Re-pulls the list and re-applies the chat's saved connection. */
  async refresh(): Promise<void> {
    await connections.reload();
    await this.loadConnection();
  }

  private remember(id: number): void {
    if (id < 1) return;
    try {
      localStorage.setItem("chronicles.lastChatConnection", String(id));
    } catch {
      // storage unavailable
    }
  }

  private async loadConnection(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) {
      this._connectionId = "0";
      this._imageId = "inherit";
      this._imageTextId = "inherit";
      return;
    }
    try {
      const info = await api.chats.get(chatId);
      store.setChatInfo(info);
      this.remember(info.connection_id ?? 0);
    } catch {
      this._connectionId = "0";
    }
  }

  private async changeConnection(key: string | number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    const value = Number(key) || 0;
    this._connectionId = String(value);
    try {
      const updated = await api.chats.updateSettings(chatId, { connection_id: value });
      store.setChatInfo(updated);
      this.remember(value);
      toast("chat connection updated", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast(message, "error");
      await this.loadConnection();
    }
  }

  private async changeImage(key: ImageKey, value: string): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    if (key === "image_connection") this._imageId = value;
    else this._imageTextId = value;
    const patch =
      value === "inherit" ? { clear: [key] } : { [key]: Number(value) || 0 };
    try {
      const updated = await api.chats.updateSettings(chatId, { image: patch });
      store.setChatInfo(updated);
      toast(`${key === "image_connection" ? "image" : "image text"} connection updated`, "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast(message, "error");
      this.syncFromStore();
    }
  }

  private guideConnection(need: "chat" | "image"): void {
    this.dispatchEvent(
      new CustomEvent("open-connection-guide", {
        detail: { need, reason: "missing" },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private chatOptions(): SelectOption[] {
    return [
      { key: "0", label: "no connection" },
      ...connectionsFor(this._connections, "chat").map((connection) => ({
        key: String(connection.id),
        label: connection.name,
        meta: [connection.type, connection.provider, connection.config?.model]
          .filter(Boolean)
          .join(" · "),
        keywords: [connection.config?.model ?? ""],
      })),
    ];
  }

  private imageOptions(connType: "image" | "image_text"): SelectOption[] {
    return [
      {
        key: "inherit",
        label: "inherit",
        meta: `default: ${this.connectionName(this.inheritedValue(connType === "image" ? "image_connection" : "image_text_connection"))}`,
      },
      { key: "0", label: "none" },
      ...connectionsFor(this._connections, connType).map((connection) => ({
        key: String(connection.id),
        label: connection.name,
        meta: [connection.type, connection.config?.model].filter(Boolean).join(" · "),
        keywords: [connection.config?.model ?? ""],
      })),
    ];
  }

  private connectionName(id: number): string {
    if (!id) return "none";
    return this._connections.find((c) => c.id === id)?.name ?? `#${id}`;
  }

  private selector(
    label: string,
    kind: string,
    value: string,
    options: SelectOption[],
    change: (value: string | number) => void,
  ) {
    return html`
      <div class="row">
        <span class="row-label">${label}<span class="kind">${kind}</span></span>
        <ui-select
          .items=${options}
          .value=${value}
          placeholder=${options[0]?.label ?? "none"}
          searchable
          virtual
          menu-min-width="280"
          row-height="42"
          menu-height="300"
          ?disabled=${!store.activeChatId}
          @change=${(e: CustomEvent<SelectChangeDetail>) => change(e.detail.key)}
        ></ui-select>
      </div>
    `;
  }

  render() {
    const chatConns = connectionsFor(this._connections, "chat");
    const imageConns = connectionsFor(this._connections, "image");
    const textConns = connectionsFor(this._connections, "image_text");
    if (chatConns.length === 0 && imageConns.length === 0 && textConns.length === 0) {
      return html`
        <button class="setup" title="No connections yet" @click=${() => this.guideConnection("chat")}>
          set up connections
        </button>
      `;
    }
    return html`
      ${chatConns.length > 0
        ? this.selector("chat", "session", this._connectionId, this.chatOptions(), (key) =>
            void this.changeConnection(key),
          )
        : html`<button class="setup" @click=${() => this.guideConnection("chat")}>
            set up a chat connection
          </button>`}
      ${this.selector(
        "image",
        "chat override",
        this._imageId,
        this.imageOptions("image"),
        (value) => void this.changeImage("image_connection", String(value)),
      )}
      ${this.selector(
        "image text",
        "chat override",
        this._imageTextId,
        this.imageOptions("image_text"),
        (value) => void this.changeImage("image_text_connection", String(value)),
      )}
    `;
  }
}

customElements.define("chat-connection", ChatConnection);
