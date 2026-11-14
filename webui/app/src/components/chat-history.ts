import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { parseRoute } from "../router";
import { confirmAction, promptText } from "./prompt-dialog";
import { nextWindowLimit, tailStart, TURN_WINDOW } from "../state/windowed";
import type { ChatTurn, ImageView } from "../api/types";

// One message row: role/member/metainfo plus edit/delete/reorder.
export class ChatHistory extends LitElement {
  static properties = {
    _turns: { state: true },
    _images: { state: true },
    _swipeDirty: { state: true },
    _streaming: { state: true },
    _buffer: { state: true },
    _windowLimit: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
        border: 1px solid var(--border);
        border-radius: 8px;
        background: var(--panel);
      }
      .head {
        display: flex;
        gap: 6px;
        align-items: center;
        padding: 5px 8px;
        border-bottom: 1px solid var(--border);
      }
      .head h3 {
        margin: 0;
        font-size: 13px;
      }
      .head .count {
        font-size: 11px;
        color: var(--muted);
      }
      .head .spacer {
        flex: 1;
      }
      .top-actions {
        display: flex;
        gap: 3px;
        align-items: center;
      }
      .top-actions .icon {
        padding: 0 6px;
        font-size: 14px;
        line-height: 1.4;
      }
      .turns {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 8px;
      }
      .turn {
        padding: 6px 8px;
        margin: 4px 0;
        border-left: 3px solid var(--border);
        content-visibility: auto;
        contain-intrinsic-size: auto 120px;
      }
      .turn.user {
        border-left-color: var(--accent);
      }
      .turn.assistant {
        border-left-color: #6fbf73;
      }
      .turn.system {
        border-left-color: var(--muted);
        color: var(--muted);
      }
      .turn.party {
        border-left-color: #c58b3e;
      }
      .turn.universe {
        border-left-color: #6f86bf;
      }
      .turn.streaming {
        border-left-color: var(--accent);
        opacity: 0.92;
      }
      .cursor {
        display: inline-block;
        margin-left: 2px;
        color: var(--accent);
        animation: blink 1s steps(2, start) infinite;
      }
      @keyframes blink {
        50% {
          opacity: 0;
        }
      }
      .meta {
        font-size: 11px;
        color: var(--muted);
        display: flex;
        gap: 8px;
        align-items: center;
      }
      .text {
        white-space: pre-wrap;
        margin: 2px 0;
      }
      .actions {
        display: flex;
        gap: 4px;
        margin-top: 4px;
        opacity: 0.6;
      }
      .actions:hover {
        opacity: 1;
      }
      .muted {
        color: var(--muted);
      }
      .image-card {
        margin: 6px 0 6px 12px;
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
      .image-card .meta {
        padding: 4px 6px;
      }
      @media (max-width: 720px) {
        .top-actions {
          display: none;
        }
      }
    `,
  ];

  declare _turns: ChatTurn[];
  declare _images: ImageView[];
  declare _swipeDirty: boolean;
  declare _streaming: boolean;
  declare _buffer: string;
  declare _windowLimit: number;
  private unsubscribe?: () => void;
  private windowMode = parseRoute().windowKind !== null;
  private lastTurnCount = -1;
  private lastChatId: number | null = null;
  private keepScroll: { height: number; top: number } | null = null;

  constructor() {
    super();
    this._windowLimit = TURN_WINDOW;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => this.sync());
    this.sync();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private sync(): void {
    this._turns = store.turns;
    this._images = store.images;
    this._swipeDirty = Object.values(store.swipes).some((s) => s.dirty && s.total > 0);
    this._streaming = store.generation.streaming;
    this._buffer = store.generation.buffer;
    if (store.activeChatId !== this.lastChatId) {
      this.lastChatId = store.activeChatId;
      this._windowLimit = TURN_WINDOW;
      this.lastTurnCount = -1;
      this.keepScroll = null;
    }
  }

  private loadOlder(): void {
    const el = this.renderRoot.querySelector(".turns") as HTMLElement | null;
    if (el) this.keepScroll = { height: el.scrollHeight, top: el.scrollTop };
    this._windowLimit = nextWindowLimit(this._windowLimit, (this._turns ?? []).length);
  }

  protected updated(): void {
    const turns = this._turns ?? [];
    const el = this.renderRoot.querySelector(".turns") as HTMLElement | null;
    if (!el) return;
    if (this.keepScroll) {
      // Prepending older turns: keep the previously visible content
      // anchored where the user was reading.
      const delta = el.scrollHeight - this.keepScroll.height;
      el.scrollTop = this.keepScroll.top + Math.max(0, delta);
      this.keepScroll = null;
      this.lastTurnCount = turns.length;
      return;
    }
    if (this._streaming || turns.length !== this.lastTurnCount) {
      el.scrollTop = el.scrollHeight;
    }
    this.lastTurnCount = turns.length;
  }

  private turnLabel(turn: ChatTurn): string {
    if (turn.member === null) return `${turn.role} · internal`;
    if (turn.member === 0) return `${turn.role} · ${store.memberName(0)}`;
    return `${turn.role} · ${store.memberName(turn.member)}`;
  }

  private openSettings(): void {
    this.dispatchEvent(new CustomEvent("open-chat-settings", { bubbles: true, composed: true }));
  }

  private popOut(): void {
    this.dispatchEvent(new CustomEvent("open-history-window", { bubbles: true, composed: true }));
  }

  private async edit(turn: ChatTurn): Promise<void> {
    const text = await promptText("Edit turn", "", turn.text);
    if (text === null || text === turn.text || !store.activeChatId) return;
    await api.chats.editTurn(store.activeChatId, turn.id, text);
    await Promise.all([store.refreshTurns(), store.refreshSwipes()]);
  }

  private async deleteTurn(turn: ChatTurn): Promise<void> {
    if (!store.activeChatId || !(await confirmAction("Delete turn", "Delete this turn?", true, "Delete"))) return;
    await api.chats.deleteTurn(store.activeChatId, turn.id);
    await Promise.all([store.refreshTurns(), store.refreshSwipes()]);
  }

  private async move(turn: ChatTurn, before: number): Promise<void> {
    if (!store.activeChatId) return;
    await api.chats.moveTurn(store.activeChatId, turn.id, before);
    await Promise.all([store.refreshTurns(), store.refreshSwipes()]);
  }

  private renderTurn(turn: ChatTurn, index: number, all: ChatTurn[]) {
    const prev = all[index - 1];
    const next = all[index + 1];
    return html`
      <div class="turn ${turn.role} ${turn.origin ?? ""}" title=${turn.summary ?? ""}>
        <div class="meta">
          <span>${this.turnLabel(turn)}</span>
          <span>#${turn.id}</span>
          ${turn.origin ? html`<span class="muted">${turn.origin}</span>` : null}
          ${turn.compressed ? html`<span>compressed</span>` : null}
        </div>
        <div class="text">${turn.text}</div>
        <div class="actions">
          <button ?disabled=${this._swipeDirty} @click=${() => this.edit(turn)}>edit</button>
          <button ?disabled=${this._swipeDirty} @click=${() => this.deleteTurn(turn)}>delete</button>
          ${prev ? html`<button ?disabled=${this._swipeDirty} @click=${() => this.move(turn, prev.id)}>up</button>` : null}
          ${next ? html`<button ?disabled=${this._swipeDirty} @click=${() => this.move(turn, all[index + 2]?.id ?? 0)}>down</button>` : null}
        </div>
      </div>
    `;
  }

  private renderImage(image: ImageView) {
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
          <button @click=${() => void this.deleteImage(image)}>delete</button>
        </div>
      </div>
    `;
  }

  private async deleteImage(image: ImageView): Promise<void> {
    if (!store.activeChatId || !(await confirmAction("Delete image", `Delete image #${image.id}?`, true, "Delete"))) return;
    await api.chats.deleteImage(store.activeChatId, image.id);
    await store.refreshImages();
  }

  render() {
    const allTurns = this._turns ?? [];
    const start = tailStart(allTurns.length, this._windowLimit);
    const turns = allTurns.slice(start);
    const images = [...(this._images ?? [])].sort((a, b) => a.position - b.position);
    let imageIdx = 0;
    const firstPosition = turns.length > 0 ? turns[0].position : Number.POSITIVE_INFINITY;
    while (imageIdx < images.length && images[imageIdx].position < firstPosition) {
      imageIdx++;
    }
    const beforeTurn = (position: number) => {
      const out: ImageView[] = [];
      while (imageIdx < images.length && images[imageIdx].position < position) {
        out.push(images[imageIdx++]);
      }
      return out;
    };
    return html`
      <div class="head">
        <h3>History</h3>
        <span class="count">${allTurns.length} turn${allTurns.length === 1 ? "" : "s"}</span>
        ${start > 0
          ? html`<button title="load older turns" @click=${this.loadOlder}>
              load older (${start})
            </button>`
          : null}
        <span class="spacer"></span>
        ${this.windowMode
          ? null
          : html`<div class="top-actions">
              <button class="icon" title="Chat settings" @click=${this.openSettings}>⚙</button>
              <button class="icon" title="Pop out history" @click=${this.popOut}>⤴</button>
            </div>`}
      </div>
      <div class="turns">
        ${turns.length === 0 && !this._streaming && images.length === 0
          ? html`<span class="muted">No turns yet.</span>`
          : turns.map((t, i, all) => html`
              ${beforeTurn(t.position).map((img) => this.renderImage(img))}
              ${this.renderTurn(t, i, all)}
            `)}
        ${images.slice(imageIdx).map((img) => this.renderImage(img))}
        ${this._streaming
          ? html`<div class="turn assistant streaming">
              <div class="meta"><span>assistant · streaming</span></div>
              <div class="text">${this._buffer}<span class="cursor">▋</span></div>
            </div>`
          : null}
      </div>
    `;
  }
}

customElements.define("chat-history", ChatHistory);
