import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { toast } from "../state/toast";
import { connections, connectionsFor } from "../state/connections";
import type { Connection } from "../api/types";
import "./ui-select";
import type { SelectChangeDetail, SelectOption } from "./ui-select";

// Chat connection quick-selector, docked left of the activity box.
export class ChatConnection extends LitElement {
  static properties = {
    _connections: { state: true },
    _connectionId: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        width: 100%;
        min-width: 0;
        flex: 0 0 auto;
      }
      ui-select.conn {
        display: block;
        width: 100%;
        font-size: 12px;
      }
      button.conn {
        width: 100%;
        font-size: 12px;
        align-self: center;
        border-color: var(--accent);
        color: var(--accent);
      }
    `,
  ];

  declare _connections: Connection[];
  declare _connectionId: string;
  private unsubscribe?: () => void;
  private unsubscribeConnections?: () => void;
  private loadedChat: number | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this._connections = [];
    this._connectionId = "0";
    this.unsubscribe = store.subscribe(() => {
      if (store.activeChatId !== this.loadedChat) {
        this.loadedChat = store.activeChatId;
        void this.loadConnection();
      } else if (store.chatInfo) {
        const id = String(store.chatInfo.connection_id ?? 0);
        if (id !== this._connectionId) this._connectionId = id;
      }
    });
    this.unsubscribeConnections = connections.subscribe((list) => {
      this._connections = connectionsFor(list, "chat");
      this.applySavedConnection();
    });
    void this.loadConnection();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeConnections?.();
    super.disconnectedCallback();
  }

  /** Keep the saved chat connection selected after the list arrives. */
  private applySavedConnection(): void {
    const storeId = String(store.chatInfo?.connection_id ?? 0);
    if (storeId !== "0") this._connectionId = storeId;
    if (
      this._connectionId !== "0" &&
      !this._connections.some((c) => String(c.id) === this._connectionId)
    ) {
      this._connectionId = this._connections.length > 0 ? String(this._connections[0].id) : "0";
    }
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
      return;
    }
    try {
      const info = await api.chats.get(chatId);
      this._connectionId = String(info.connection_id ?? 0);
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

  private guideConnection(): void {
    this.dispatchEvent(
      new CustomEvent("open-connection-guide", {
        detail: { need: "chat", reason: "missing" },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private connectionOptions(): SelectOption[] {
    return [
      { key: "0", label: "no connection" },
      ...this._connections.map((connection) => ({
        key: String(connection.id),
        label: connection.name,
        meta: [connection.type, connection.provider, connection.config?.model]
          .filter(Boolean)
          .join(" · "),
      })),
    ];
  }

  render() {
    if (this._connections.length === 0) {
      return html`
        <button class="conn setup" title="No chat connections yet" @click=${this.guideConnection}>
          set up connection
        </button>
      `;
    }
    return html`
      <ui-select
        class="conn"
        .items=${this.connectionOptions()}
        .value=${this._connectionId}
        placeholder="no connection"
        searchable
        virtual
        row-height="30"
        menu-height="280"
        ?disabled=${!store.activeChatId}
        @change=${(e: CustomEvent<SelectChangeDetail>) => void this.changeConnection(e.detail.key)}
      ></ui-select>
    `;
  }
}

customElements.define("chat-connection", ChatConnection);
