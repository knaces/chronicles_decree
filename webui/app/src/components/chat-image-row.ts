import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import type { ImageView } from "../api/types";

// One generated image card row (display-only, interleaved with turns).
export class ChatImageRow extends LitElement {
  static properties = {
    image: { attribute: false },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .image-card {
        margin: 6px 20px;
        border: 1px solid var(--border);
        border-radius: 8px;
        overflow: hidden;
        background: var(--bg);
      }
      .image-card img {
        display: block;
        width: 100%;
        max-height: 420px;
        object-fit: contain;
        background: #111;
      }
      .image-placeholder {
        width: 100%;
        aspect-ratio: 16 / 9;
        display: grid;
        place-items: center;
        color: var(--muted);
        background: repeating-linear-gradient(45deg, #151515, #151515 10px, #1b1b1b 10px, #1b1b1b 20px);
      }
      .image-placeholder.error {
        color: var(--danger);
      }
      .meta {
        display: flex;
        gap: 8px;
        align-items: center;
        font-size: 11px;
        color: var(--muted);
        padding: 4px 6px;
      }
      .spacer {
        flex: 1;
      }
      .muted {
        color: var(--muted);
      }
    `,
  ];

  declare image: ImageView;

  constructor() {
    super();
    this.image = {} as ImageView;
  }

  render() {
    const image = this.image;
    const pending = image.status === "queued" || image.status === "generating";
    return html`
      <div class="image-card ${image.status}">
        ${pending
          ? html`<div class="image-placeholder"><span>image ${image.status}…</span></div>`
          : image.status === "ready"
            ? html`<img src=${image.url} alt=${image.prompt || "generated image"} loading="lazy" />`
            : html`<div class="image-placeholder error">
                <span>${image.status}${image.error ? `: ${image.error}` : ""}</span>
              </div>`}
        <div class="meta">
          <span>image #${image.id}</span>
          ${image.origin ? html`<span class="muted">${image.origin}</span>` : null}
          ${image.prompt ? html`<span class="muted">${image.prompt.slice(0, 80)}</span>` : null}
          <span class="spacer"></span>
          <button
            @click=${() =>
              this.dispatchEvent(new CustomEvent("delete-image", {
                detail: image,
                bubbles: true,
                composed: true,
              }))}
          >delete</button>
        </div>
      </div>
    `;
  }
}

customElements.define("chat-image-row", ChatImageRow);
