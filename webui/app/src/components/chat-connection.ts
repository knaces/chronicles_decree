import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { loadConnectionsFor } from "../state/connections";
import type { Connection } from "../api/types";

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
        display: flex;
        align-items: center;
        flex: 0 0 180px;
        min-width: 0;
      }
      select.conn {
        width: 100%;
        font-size: 12px;
        align-self: center;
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
  private unsubscribeSync?: () => void;
  private loadedChat: number | null = null;
  private refreshTimer?: ReturnType<typeof setInterval>;

  connectedCallback(): void {
    super.connectedCallback();
    this._connections = [];
    this._connectionId = "0";
    this.unsubscribe = store.subscribe(() => {
      if (store.activeChatId !== this.loadedChat) {
        this.loadedChat = store.activeChatId;
        void this.loadConnections();
        void this.loadConnection();
      } else if (store.chatInfo) {
        const id = String(store.chatInfo.connection_id ?? 0);
        if (id !== this._connectionId) this._connectionId = id;
      }
    });
    this.unsubscribeSync = sync.on((msg) => {
      if (msg.type === "CONNECTIONS_CHANGED") void this.loadConnections();
    });
    window.addEventListener("focus", this.onFocus);
    window.addEventListener("chronicles:connections-changed", this.onFocus);
    document.addEventListener("visibilitychange", this.onFocus);
    this.refreshTimer = setInterval(() => {
      if (!document.hidden) void this.loadConnections();
    }, 30_000);
    void this.loadConnections();
    void this.loadConnection();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeSync?.();
    window.removeEventListener("focus", this.onFocus);
    window.removeEventListener("chronicles:connections-changed", this.onFocus);
    document.removeEventListener("visibilitychange", this.onFocus);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    super.disconnectedCallback();
  }

  private onFocus = (): void => {
    if (document.hidden) return;
    void this.loadConnections();
  };

  private async loadConnections(): Promise<void> {
    try {
      this._connections = await loadConnectionsFor("chat");
    } catch {
      this._connections = [];
    }
    // Keep the saved chat connection selected even when the list arrives
    // after the initial render (a stale `.value` used to fall back to the
    // first option).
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
    await this.loadConnections();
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

  private async changeConnection(e: Event): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    const value = Number((e.target as HTMLSelectElement).value) || 0;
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

  render() {
    if (this._connections.length === 0) {
      return html`
        <button class="conn setup" title="No chat connections yet" @click=${this.guideConnection}>
          set up connection
        </button>
      `;
    }
    return html`
      <select
        class="conn"
        title="Chat connection"
        .value=${this._connectionId}
        @change=${this.changeConnection}
        ?disabled=${!store.activeChatId}
      >
        <option value="0" ?selected=${this._connectionId === "0"}>no connection</option>
        ${this._connections.map(
          (c) => html`<option value=${String(c.id)} ?selected=${String(c.id) === this._connectionId}>${c.name}</option>`,
        )}
      </select>
    `;
  }
}

customElements.define("chat-connection", ChatConnection);
