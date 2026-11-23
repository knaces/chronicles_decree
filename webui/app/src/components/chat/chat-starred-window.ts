import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import "./chat-starred-panel";

// Standalone Starred window (`?window=chat-starred&chat=<id>`).
export class ChatStarredWindow extends LitElement {
  static properties = {
    chatId: { type: Number },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-2);
        padding: var(--space-3);
        min-height: 100vh;
        align-content: start;
      }
      header {
        display: flex;
        gap: var(--space-2);
        align-items: center;
      }
      .spacer { flex: 1; }
    `,
  ];

  declare chatId: number;

  constructor() {
    super();
    this.chatId = 0;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (!this.chatId) this.chatId = store.activeChatId ?? 0;
  }

  render() {
    return html`
      <header>
        <strong>Starred</strong>
        <span class="spacer"></span>
        <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      ${this.chatId
        ? html`<chat-starred-panel .chatId=${this.chatId}></chat-starred-panel>`
        : html`<div class="muted">No chat selected.</div>`}
    `;
  }
}

customElements.define("chat-starred-window", ChatStarredWindow);

declare global {
  interface HTMLElementTagNameMap {
    "chat-starred-window": ChatStarredWindow;
  }
}
