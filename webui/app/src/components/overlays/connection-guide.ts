import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import type { ConnectionNeed } from "../../state/connections";
import type { ConnectionGuideReason } from "../../state/windowing";
import "../ui/ui-dialog";

// Guides the user from a blocked action (no chat/image connection) to
// the surface that fixes it. Rendered as an app-shell overlay; the
// primary action hands off to Settings → Connections or Chat Settings.
export class ConnectionGuide extends LitElement {
  static properties = {
    need: { attribute: false },
    reason: { attribute: false },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: contents;
      }
      p {
        margin: 0;
        color: var(--muted);
        font-size: calc(var(--font-label) + 1px);
      }
      ol {
        margin: 0;
        padding-left: 18px;
        color: var(--muted);
        font-size: var(--font-label);
        display: grid;
        gap: 3px;
      }
      .actions {
        justify-content: flex-end;
      }
    `,
  ];

  declare need: ConnectionNeed;
  declare reason: ConnectionGuideReason;

  constructor() {
    super();
    this.need = "chat";
    this.reason = "missing";
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private close(): void {
    this.emit("close");
  }

  private openConnections(): void {
    this.emit("open-settings", { tab: "connections" });
  }

  private openChatSettings(): void {
    this.emit("open-chat-settings", { tab: this.need === "image" ? "images" : "general" });
  }

  private heading(): string {
    if (this.need === "image") {
      return this.reason === "missing" ? "No image connection yet" : "No image connection selected";
    }
    return this.reason === "missing" ? "No chat connection yet" : "No connection selected";
  }

  private body(): string {
    if (this.need === "image") {
      return this.reason === "missing"
        ? "Image generation needs an image-capable connection: type image, or multimodal with the image capability."
        : "This chat has no image connection. Pick one in Chat Settings → Images, or create one in Settings → Connections.";
    }
    return this.reason === "missing"
      ? "Replies need a connection: a provider account (API) plus a model profile."
      : "This chat has no connection. Pick one in Chat Settings → General, or create one in Settings → Connections.";
  }

  render() {
    const missing = this.reason === "missing";
    return html`
      <ui-dialog
        .open=${true}
        heading=${this.heading()}
        width="min(480px, 92vw)"
        @dialog-close=${() => this.close()}
      >
        <p>${this.body()}</p>
        ${missing
          ? html`<ol>
              <li>Open Settings → Connections.</li>
              <li>Add an API account (base URL + secret key).</li>
              <li>Add a ${this.need === "image" ? "image" : "chat"} connection (choose a model).</li>
              <li>Return here and pick it${this.need === "image" ? " in Chat Settings → Images" : ""}.</li>
            </ol>`
          : null}
        <div slot="footer" class="actions">
          <button @click=${this.close}>not now</button>
          ${missing
            ? null
            : html`<button @click=${this.openConnections}>connections</button>`}
          ${missing
            ? html`<button class="primary" @click=${this.openConnections}>open settings → connections</button>`
            : html`<button class="primary" @click=${this.openChatSettings}>
                open ${this.need === "image" ? "image settings" : "chat settings"}
              </button>`}
        </div>
      </ui-dialog>
    `;
  }
}

customElements.define("connection-guide", ConnectionGuide);
