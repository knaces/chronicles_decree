import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { parseRoute } from "../router";
import { confirmAction, promptText } from "./prompt-dialog";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { regenerateTurn } from "../state/regenerate";
import { turnMetaLabel } from "../state/turn-meta";
import type { ChatTurn, ImageView } from "../api/types";
import "./virtual-scroller";
import "./inline-edit";
import type { VirtualScroller, Key } from "./virtual-scroller";

type ChatRow =
  | { kind: "turn"; turn: ChatTurn }
  | { kind: "image"; image: ImageView }
  | { kind: "stream"; text: string };

// Main chat tail: a fixed newest pull rendered through the virtual scroller.
// Older/filtered history lives in the history-browser overlay.
export class ChatHistory extends LitElement {
  static properties = {
    _turns: { state: true },
    _rows: { state: true },
    _draftDirty: { state: true },
    _streaming: { state: true },
    _buffer: { state: true },
    _focusedTurnId: { state: true },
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
      virtual-scroller {
        flex: 1;
        min-height: 0;
      }
      .turn {
        padding: 6px 8px;
        margin: 4px 8px;
        border-left: 3px solid var(--border);
        border-radius: 0 4px 4px 0;
      }
      .turn.focused {
        background: rgba(124, 156, 255, 0.12);
        outline: 1px solid var(--accent);
      }
      .turn.user {
        border-left-color: var(--accent);
      }
      .turn.assistant {
        border-left-color: #6fbf73;
      }
      .turn.greeting {
        border-left-color: #9a7bd0;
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
  declare _rows: ChatRow[];
  declare _draftDirty: boolean;
  declare _streaming: boolean;
  declare _buffer: string;
  declare _focusedTurnId: number | null;

  private unsubscribe?: () => void;
  private windowMode = parseRoute().windowKind !== null;
  private lastChatId: number | null = null;
  private lastTailId: number | null = null;
  private stickBottom = true;
  private pendingFocus: number | null = null;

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
    const chatChanged = store.activeChatId !== this.lastChatId;
    if (chatChanged) {
      this.lastChatId = store.activeChatId;
      this.stickBottom = true;
      this.lastTailId = null;
      this.pendingFocus = null;
    }
    const focusChanged = store.focusedTurnId !== this._focusedTurnId;
    this._turns = store.turns;
    this._draftDirty = Object.values(store.drafts).some((d) => d.dirty && d.total > 0);
    this._streaming = store.generation.streaming;
    this._buffer = store.generation.buffer;
    this._focusedTurnId = store.focusedTurnId;
    this._rows = this.buildRows();
    if (focusChanged && store.focusedTurnId !== null) {
      this.stickBottom = false;
      this.pendingFocus = store.focusedTurnId;
    }
  }

  private buildRows(): ChatRow[] {
    const turns = this._turns ?? [];
    if (this._streaming) {
      // Keep the stream row out of the merge below; it is always last.
    }
    const minPosition = turns.length ? turns[0].position : Number.NEGATIVE_INFINITY;
    const turnIds = new Set(turns.map((turn) => turn.id));
    const images = (store.images ?? [])
      .filter(
        (img) =>
          img.status !== "cancelled" &&
          (img.anchor_turn_id != null
            ? turnIds.has(img.anchor_turn_id)
            : img.position >= minPosition),
      )
      .sort((a, b) => a.position - b.position || a.id - b.id);
    const rows: ChatRow[] = [];
    let ti = 0;
    let ii = 0;
    while (ti < turns.length || ii < images.length) {
      const turn = turns[ti];
      const image = images[ii];
      if (turn && (!image || turn.position <= image.position)) {
        rows.push({ kind: "turn", turn });
        ti++;
      } else if (image) {
        rows.push({ kind: "image", image });
        ii++;
      }
    }
    if (this._streaming) rows.push({ kind: "stream", text: this._buffer });
    return rows;
  }

  private rowKey = (row: ChatRow): Key => {
    if (row.kind === "turn") return `t:${row.turn.id}`;
    if (row.kind === "image") return `i:${row.image.id}`;
    return "stream";
  };

  private renderRow = (row: ChatRow) => {
    if (row.kind === "turn") return this.renderTurn(row.turn);
    if (row.kind === "image") return this.renderImage(row.image);
    return html`
      <div class="turn assistant streaming">
        <div class="meta"><span>assistant · streaming</span></div>
        <div class="text">${row.text}<span class="cursor">▌</span></div>
      </div>
    `;
  };

  protected updated(): void {
    const scroller = this.renderRoot.querySelector("virtual-scroller") as VirtualScroller<ChatRow> | null;
    if (!scroller) return;
    const tail = this._turns[this._turns.length - 1]?.id ?? null;
    const tailChanged = tail !== null && tail !== this.lastTailId;
    this.lastTailId = tail;
    if (this.pendingFocus !== null) {
      const index = this._rows.findIndex(
        (row) => row.kind === "turn" && row.turn.id === this.pendingFocus,
      );
      this.pendingFocus = null;
      if (index >= 0) {
        setTimeout(() => scroller.scrollToIndex(index), 0);
        return;
      }
    }
    if (this.stickBottom && (this._streaming || tailChanged || this._rows.length === 0)) {
      setTimeout(() => scroller.scrollToBottom(), 0);
    }
  }

  private onScrollEnd = (): void => {
    const scroller = this.renderRoot.querySelector("virtual-scroller") as VirtualScroller<ChatRow> | null;
    if (scroller) this.stickBottom = scroller.isAtBottom(96);
  };

  private onScrollIndex = (): void => {
    const scroller = this.renderRoot.querySelector("virtual-scroller") as VirtualScroller<ChatRow> | null;
    if (scroller) this.stickBottom = scroller.isAtBottom(96);
  };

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

  private browseHistory(): void {
    this.dispatchEvent(new CustomEvent("open-history-browser", { bubbles: true, composed: true }));
  }

  private async returnToLatest(): Promise<void> {
    this.stickBottom = true;
    await store.returnToLatest();
    await this.updateComplete;
    const scroller = this.renderRoot.querySelector("virtual-scroller") as VirtualScroller<ChatRow> | null;
    await scroller?.updateComplete;
    scroller?.scrollToBottom();
  }

  private async edit(turn: ChatTurn, text: string): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !text.trim() || text === turn.text) return;
    try {
      await api.chats.editTurn(chatId, turn.id, text);
      await Promise.all([store.refreshTurns(), store.refreshDrafts()]);
      sync.post({ type: "TURN_UPDATE", chatId, payload: { turn: turn.id } });
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private canRegenerate(turn: ChatTurn): boolean {
    if (turn.role !== "assistant") return false;
    const meta = turn.meta;
    if (!meta) return turn.member !== null;
    if (meta.system || meta.source === "injected") return false;
    return meta.owner_kind === "universe" || meta.owner_kind === "party" || turn.member !== null;
  }

  private async regenerate(turn: ChatTurn): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !this.canRegenerate(turn) || this._draftDirty) return;
    try {
      await regenerateTurn(chatId, turn.id);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async branch(turn: ChatTurn): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || this._draftDirty) return;
    const suggested = `${store.chatInfo?.name ?? "chat"} � branch`;
    const name = await promptText(
      "Branch chat",
      `Copy the story through turn #${turn.id} into a new chat? The source chat stays untouched.`,
      suggested,
    );
    if (name === null) return;
    try {
      const info = await api.chats.branch(chatId, turn.id, name.trim() || undefined);
      toast(`branched to ${info.name ?? `chat ${info.id}`}`, "success");
      this.dispatchEvent(new CustomEvent<number>("select-chat", { detail: info.id, bubbles: true, composed: true }));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async deleteTurn(turn: ChatTurn): Promise<void> {
    if (!store.activeChatId || !(await confirmAction("Delete turn", "Delete this turn?", true, "Delete"))) return;
    await api.chats.deleteTurn(store.activeChatId, turn.id);
    await Promise.all([store.refreshTurns(), store.refreshDrafts()]);
  }

  private async move(turn: ChatTurn, before: number): Promise<void> {
    if (!store.activeChatId) return;
    await api.chats.moveTurn(store.activeChatId, turn.id, before);
    await Promise.all([store.refreshTurns(), store.refreshDrafts()]);
  }

  private renderTurn(turn: ChatTurn) {
    const index = this._turns.findIndex((t) => t.id === turn.id);
    const prev = index > 0 ? this._turns[index - 1] : undefined;
    const next = index >= 0 ? this._turns[index + 1] : undefined;
    const focused = turn.id === this._focusedTurnId;
    return html`
      <div
        class="turn ${turn.role} ${turn.origin ?? ""} ${focused ? "focused" : ""}"
        title=${turn.summary ?? ""}
      >
        <div class="meta">
          <span>${this.turnLabel(turn)}</span>
          <span>#${turn.id}</span>
          ${turn.origin ? html`<span class="muted">${turn.origin}</span>` : null}
          ${turnMetaLabel(turn.meta) ? html`<span class="muted">${turnMetaLabel(turn.meta)}</span>` : null}
          ${turn.compressed ? html`<span>compressed</span>` : null}
        </div>
        <inline-edit
          .value=${turn.text}
          .editable=${!this._draftDirty}
          @save=${(e: CustomEvent<{ text: string }>) => this.edit(turn, e.detail.text)}
        ></inline-edit>
        <div class="actions">
          ${this.canRegenerate(turn)
            ? html`<button ?disabled=${this._draftDirty} @click=${() => this.regenerate(turn)}>regen</button>`
            : null}
          <button ?disabled=${this._draftDirty} @click=${() => this.branch(turn)}>branch</button>
          <button ?disabled=${this._draftDirty} @click=${() => this.deleteTurn(turn)}>delete</button>
          ${prev ? html`<button ?disabled=${this._draftDirty} @click=${() => this.move(turn, prev.id)}>up</button>` : null}
          ${next ? html`<button ?disabled=${this._draftDirty} @click=${() => this.move(turn, this._turns[index + 2]?.id ?? 0)}>down</button>` : null}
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
    const turns = this._turns ?? [];
    const total = store.chatInfo?.turns;
    return html`
      <div class="head">
        <h3>History</h3>
        <span class="count">
          ${turns.length}${total && total > turns.length ? ` of ${total}` : ""} turn${turns.length === 1 ? "" : "s"}
        </span>
        <button title="Browse and filter older history" @click=${this.browseHistory}>browse</button>
        ${this._focusedTurnId !== null
          ? html`<button title="Return to the newest turns" @click=${this.returnToLatest}>latest</button>`
          : null}
        <span class="spacer"></span>
        ${this.windowMode
          ? null
          : html`<div class="top-actions">
              <button class="icon" title="Chat settings" @click=${this.openSettings}>⚙</button>
              <button class="icon" title="Pop out history" @click=${this.popOut}>↗</button>
            </div>`}
      </div>
      <virtual-scroller
        .items=${this._rows}
        .itemSize=${110}
        .numToleratedItems=${6}
        .renderItem=${this.renderRow}
        .itemKey=${this.rowKey}
        @scroll-index-change=${this.onScrollIndex}
        @scroll-end=${this.onScrollEnd}
      ></virtual-scroller>
    `;
  }
}

customElements.define("chat-history", ChatHistory);
