import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { dispatchMenuCommand } from "../menu/commands";
import type { ChatConnection } from "./chat-connection";
import "./chat-connection";
import "./activity-box";

// Activity rail / window: status + queue, then quick connection switching
// (chat, image, image text). Docked in the chat workspace or popped out as
// ?window=activity.
export class ActivityPanel extends LitElement {
  static properties = {
    standalone: { type: Boolean, reflect: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        grid-template-rows: auto auto 1fr;
        gap: 6px;
        min-width: 0;
        min-height: 0;
        height: 100%;
        overflow: hidden;
      }
      :host([standalone]) {
        padding: 10px;
        background: var(--bg);
      }
      header {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      header .title {
        font-size: var(--font-hint);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      header button {
        flex: 0 0 auto;
        padding: 1px 6px;
        line-height: 18px;
        font-size: var(--font-label);
      }
      .body {
        min-height: 0;
        overflow: auto;
        display: grid;
        align-content: start;
        gap: 6px;
      }
      .body activity-box {
        display: block;
        min-height: 0;
      }
    `,
  ];

  declare standalone: boolean;

  constructor() {
    super();
    this.standalone = false;
  }

  private reload(): void {
    const panel = this.renderRoot.querySelector("chat-connection") as ChatConnection | null;
    if (panel) void panel.refresh();
  }

  /** Public: refresh the connection list (used by the workspace on open). */
  async refresh(): Promise<void> {
    const panel = this.renderRoot.querySelector("chat-connection") as ChatConnection | null;
    if (panel) await panel.refresh();
  }

  private openConnections(): void {
    dispatchMenuCommand(this, { type: "open-settings", tab: "connections" });
  }

  private popout(): void {
    this.dispatchEvent(
      new CustomEvent("open-activity-window", { bubbles: true, composed: true }),
    );
  }

  render() {
    return html`
      <header>
        <span class="title">${store.chatInfo?.name || "activity"}</span>
        <button type="button" title="Connection settings" @click=${this.openConnections}>⚙</button>
        <button type="button" title="Reload connections" @click=${this.reload}>⟳</button>
        ${this.standalone
          ? null
          : html`<button type="button" title="Pop out activity" @click=${this.popout}>⤢</button>`}
      </header>
      <chat-connection></chat-connection>
      <div class="body"><activity-box></activity-box></div>
    `;
  }
}

customElements.define("activity-panel", ActivityPanel);
