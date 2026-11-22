import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { parseRoute } from "../../router";
import "./chat-state-panel";

/**
 * Standalone State notes window (`?window=chat-state&chat=<id>`). The panel
 * itself is shared with the in-shell overlay, so editing/autosave behavior is
 * identical in both places.
 */
export class ChatStateWindow extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        height: 100%;
        min-height: 0;
        padding: var(--space-2);
        box-sizing: border-box;
      }
      header {
        display: flex;
        align-items: baseline;
        gap: var(--space-2);
        flex-wrap: wrap;
      }
      header h3 {
        margin: 0;
        font-size: var(--font-body);
      }
      .spacer {
        flex: 1;
      }
      .meta {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .body {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding-right: 4px;
      }
    `,
  ];

  private close(): void {
    if (parseRoute().windowKind) {
      window.close();
      return;
    }
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  render() {
    const chatId = store.activeChatId ?? 0;
    return html`
      <header>
        <h3>State notes</h3>
        ${chatId ? html`<span class="meta">chat #${chatId}</span>` : null}
        <span class="spacer"></span>
        <button type="button" @click=${this.close}>close</button>
      </header>
      <div class="body">
        ${chatId
          ? html`<chat-state-panel .chatId=${chatId}></chat-state-panel>`
          : html`<div class="hint">Open a chat to edit its state notes.</div>`}
      </div>
    `;
  }
}

customElements.define("chat-state-window", ChatStateWindow);
