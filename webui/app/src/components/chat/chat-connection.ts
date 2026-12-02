import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { api } from "../../api/client";
import { toast } from "../../state/toast";
import { connections, connectionOptions, connectionsFor } from "../../state/connections";
import type { ConnectionOption } from "../../state/connections";
import type { Connection } from "../../api/types";
import "../ui/ui-picker";
import type { PickerChangeDetail } from "../ui/ui-picker";
import { errorMessage } from "../../api/errors";
import { rememberChatConnection } from "../../state/last-connection";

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
        font-size: calc(var(--font-hint) - 1px);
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
      ui-picker {
        display: block;
        width: 100%;
        font-size: var(--font-label);
      }
      button.setup {
        width: 100%;
        font-size: var(--font-label);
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
    rememberChatConnection(id);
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
      const cached = store.chatInfo;
      const info = cached?.id === chatId ? cached : await store.refreshChatSettings();
      if (!info || store.activeChatId !== chatId) return;
      this.syncFromStore();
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
      const message = errorMessage(err);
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
      const message = errorMessage(err);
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

  private chatOptions(): ConnectionOption[] {
    return connectionOptions(connectionsFor(this._connections, "chat"), {
      head: [{ key: "0", label: "no connection" }],
      meta: ["type", "provider", "model"],
    });
  }

  private imageOptions(connType: "image" | "image_text"): ConnectionOption[] {
    const inherited = this.inheritedValue(
      connType === "image" ? "image_connection" : "image_text_connection",
    );
    return connectionOptions(connectionsFor(this._connections, connType), {
      head: [
        {
          key: "inherit",
          label: "inherit",
          meta: `default: ${this.connectionName(inherited)}`,
        },
        { key: "0", label: "none" },
      ],
      meta: ["type", "model"],
    });
  }

  private connectionName(id: number): string {
    if (!id) return "none";
    return this._connections.find((c) => c.id === id)?.name ?? `#${id}`;
  }

  private selector(
    label: string,
    kind: string,
    value: string,
    options: ConnectionOption[],
    change: (value: string | number) => void,
  ) {
    return html`
      <div class="row">
        <span class="row-label">${label}<span class="kind">${kind}</span></span>
        <ui-picker
          .items=${options}
          .value=${value}
          placeholder=${options[0]?.label ?? "none"}
          searchable
          virtual
          menu-min-width="280"
          row-height="42"
          menu-height="300"
          ?disabled=${!store.activeChatId}
          @change=${(e: CustomEvent<PickerChangeDetail>) => change(e.detail.key)}
        ></ui-picker>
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
