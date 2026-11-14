import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { sync } from "../state/sync";
import { parseRoute } from "../router";

// Prompt input: emits "send-prompt" (the shell owns the queue).
export class PromptBar extends LitElement {
  static properties = {
    _text: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        gap: 8px;
        padding: 8px 0;
        align-items: stretch;
        height: 100%;
      }
      textarea {
        flex: 1;
        min-height: 40px;
        resize: none;
      }
      button {
        align-self: stretch;
      }
    `,
  ];

  declare _text: string;
  declare _busy: boolean;
  private unsubscribe?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this._text = "";
    this._busy = false;
    this.unsubscribe = store.subscribe(() => {
      this._busy = store.generation.streaming ||
        store.queue.some((q) => q.state === "pending" || q.state === "running");
      if (store.promptDraft !== null) {
        this._text = store.promptDraft;
        store.clearPromptDraft();
      }
    });
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private send(): void {
    const text = this._text.trim();
    const chatId = store.activeChatId;
    if (!text || this._busy || !chatId) return;
    this._text = "";
    if (parseRoute().windowKind !== null) {
      // Child windows have no queue: hand the prompt to the master shell.
      sync.post({ type: "SEND_PROMPT", chatId, payload: { text } });
      return;
    }
    this.dispatchEvent(
      new CustomEvent("send-prompt", { detail: text, bubbles: true, composed: true }),
    );
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      this.send();
    }
  }

  render() {
    return html`
      <textarea
        placeholder="Write a message…"
        .value=${this._text}
        @input=${(e: Event) => (this._text = (e.target as HTMLTextAreaElement).value)}
        @keydown=${this.onKey}
        ?disabled=${!store.activeChatId}
      ></textarea>
      <button ?disabled=${this._busy || !store.activeChatId} @click=${this.send}>Send</button>
    `;
  }
}

customElements.define("prompt-bar", PromptBar);
