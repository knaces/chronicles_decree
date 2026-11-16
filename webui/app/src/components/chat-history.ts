import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { parseRoute } from "../router";
import { confirmAction, promptText } from "./prompt-dialog";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { regenerateTurn, continueTurn } from "../state/regenerate";
import { reasoningOf } from "../state/turn-meta";
import type { ChatTurn, ImageView } from "../api/types";
import "./virtual-scroller";
import "./inline-edit";
import "./last-reply";
import type { VirtualScroller, Key } from "./virtual-scroller";

type ChatRow =
  | { kind: "turn"; turn: ChatTurn }
  | { kind: "image"; image: ImageView }
  | { kind: "tail"; turns: ChatTurn[] };

// Main chat tail: a fixed newest pull rendered through the virtual scroller.
// Older/filtered history lives in the history-browser overlay. The newest
// assistant group is reserved for the scroller's tail row (last-reply), so
// it can be swiped/continued and then joins history when a new group starts.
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
        padding: 4px 8px 6px;
        margin: 4px 8px;
        border-left: 3px solid var(--border);
        border-radius: 0 4px 4px 0;
      }
      .tail {
        padding: 0 8px 4px;
      }
      .tail last-reply {
        display: block;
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
      .turn-head {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        color: var(--muted);
        margin: 0 0 3px;
        min-height: 20px;
      }
      .turn-line {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .turn-line .turn-no {
        color: var(--fg);
        opacity: 0.85;
      }
      .turn-line .owner {
        color: var(--fg);
        font-weight: 600;
      }
      .turn-line .time {
        color: var(--muted);
      }
      .turn-line .badge {
        display: inline-block;
        margin-left: 6px;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 6px;
        font-size: 10px;
        color: var(--muted);
        line-height: 15px;
      }
      .icons {
        display: flex;
        flex: 0 0 auto;
        gap: 2px;
        align-items: center;
        margin-left: auto;
        opacity: 0.55;
      }
      .turn:hover .icons,
      .icons:focus-within {
        opacity: 1;
      }
      .icons .icon {
        padding: 0 4px;
        line-height: 16px;
        font-size: 12px;
        border-color: transparent;
        background: transparent;
        color: var(--muted);
      }
      .icons .icon:hover:not(:disabled) {
        color: var(--accent);
        border-color: var(--border);
      }
      .icons .icon.danger:hover:not(:disabled) {
        color: var(--danger);
        border-color: var(--danger);
      }
      .thinking {
        margin: 2px 0 4px;
        border: 1px dashed var(--border);
        border-radius: 6px;
        padding: 2px 6px;
        font-size: 11px;
        color: var(--muted);
      }
      .thinking summary {
        cursor: pointer;
        color: var(--muted);
      }
      .thinking-text {
        white-space: pre-wrap;
        margin-top: 4px;
        max-height: 260px;
        overflow: auto;
        font-style: italic;
      }
      .meta {
        font-size: 11px;
        color: var(--muted);
        display: flex;
        gap: 8px;
        align-items: center;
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

  /** Newest assistant group, reserved for the tail row when nothing is open. */
  private tailTurns(turns: ChatTurn[]): ChatTurn[] {
    if (turns.length === 0) return [];
    if (Object.values(store.drafts).some((d) => d.total > 0)) return [];
    const last = turns[turns.length - 1];
    if (last.role !== "assistant") return [];
    const meta = last.meta;
    if (meta?.system || meta?.source === "injected" || meta?.owner_kind === "greeting") return [];
    const groupId = meta?.group_id ?? "";
    if (!groupId) return [last];
    const out: ChatTurn[] = [];
    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i];
      if (turn.role !== "assistant" || (turn.meta?.group_id ?? "") !== groupId) break;
      out.unshift(turn);
    }
    return out;
  }

  private hasLiveTail(): boolean {
    if (this._streaming) return true;
    if (Object.values(store.drafts).some((d) => d.total > 0)) return true;
    return Object.values(store.partyJobs).some((job) => job.state !== "done");
  }

  private buildRows(): ChatRow[] {
    const turns = this._turns ?? [];
    const tail = this.tailTurns(turns);
    const tailIds = new Set(tail.map((turn) => turn.id));
    const historyTurns = turns.filter((turn) => !tailIds.has(turn.id));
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
    while (ti < historyTurns.length || ii < images.length) {
      const turn = historyTurns[ti];
      const image = images[ii];
      if (turn && (!image || turn.position <= image.position)) {
        rows.push({ kind: "turn", turn });
        ti++;
      } else if (image) {
        rows.push({ kind: "image", image });
        ii++;
      }
    }
    if (tail.length > 0 || this.hasLiveTail()) {
      rows.push({ kind: "tail", turns: tail });
    }
    return rows;
  }

  private rowKey = (row: ChatRow): Key => {
    if (row.kind === "turn") return `t:${row.turn.id}`;
    if (row.kind === "image") return `i:${row.image.id}`;
    return "tail";
  };

  private renderRow = (row: ChatRow) => {
    if (row.kind === "turn") return this.renderTurn(row.turn);
    if (row.kind === "image") return this.renderImage(row.image);
    return this.renderTail(row.turns);
  };

  private renderTail(turns: ChatTurn[]) {
    return html`
      <div class="tail">
        <last-reply
          .turns=${turns}
          hide-empty
          @swipe-turn=${(e: CustomEvent<ChatTurn>) => this.swipe(e.detail)}
          @continue-turn=${(e: CustomEvent<ChatTurn>) => this.continueMessage(e.detail)}
          @branch-turn=${(e: CustomEvent<ChatTurn>) => this.branch(e.detail)}
          @delete-turn=${(e: CustomEvent<ChatTurn>) => this.deleteTurn(e.detail)}
          @edit-turn=${(e: CustomEvent<{ turn: ChatTurn; text: string }>) =>
            this.edit(e.detail.turn, e.detail.text)}
        ></last-reply>
      </div>
    `;
  }

  private async swipe(turn: ChatTurn): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || this._draftDirty || this._streaming) return;
    try {
      await regenerateTurn(chatId, turn.id);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async continueMessage(turn: ChatTurn): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || this._streaming) return;
    try {
      await continueTurn(chatId, turn.id);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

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

  private ownerLabel(turn: ChatTurn): string {
    if (turn.member === null) {
      return turn.role === "assistant" ? "Universe" : turn.role === "user" ? "User" : "System";
    }
    return store.memberName(turn.member);
  }

  private formatTurnTime(ts: number): string {
    if (!ts) return "";
    const date = new Date(ts * 1000);
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  private openSettings(): void {
    this.dispatchEvent(
      new CustomEvent("open-chat-settings", {
        detail: { tab: "history" },
        bubbles: true,
        composed: true,
      }),
    );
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
    if (before === 0) {
      const ok = await confirmAction(
        "Move to the end",
        "Moving this turn to the end makes it the newest message and clears its regeneration lineage. Continue?",
        true,
        "Move",
      );
      if (!ok) return;
    }
    await api.chats.moveTurn(store.activeChatId, turn.id, before);
    await Promise.all([store.refreshTurns(), store.refreshDrafts()]);
  }

  private renderTurn(turn: ChatTurn) {
    const index = this._turns.findIndex((t) => t.id === turn.id);
    const prev = index > 0 ? this._turns[index - 1] : undefined;
    const next = index >= 0 ? this._turns[index + 1] : undefined;
    const focused = turn.id === this._focusedTurnId;
    const reasoning = reasoningOf(turn.meta);
    return html`
      <div
        class="turn ${turn.role} ${turn.origin ?? ""} ${focused ? "focused" : ""}"
        title=${turn.summary ?? ""}
      >
        <div class="turn-head">
          <span class="turn-line">
            <span class="turn-no">#${turn.id}</span><span>: </span><span class="owner">${this.ownerLabel(turn)}</span><span> - </span><span class="time">${this.formatTurnTime(turn.ts)}</span>${turn.origin ? html`<span class="badge">${turn.origin}</span>` : null}${turn.compressed ? html`<span class="badge">compressed</span>` : null}
          </span>
          <div class="icons">
            <button
              class="icon"
              title="Branch chat from this turn"
              ?disabled=${this._draftDirty}
              @click=${() => this.branch(turn)}
            >⧉</button>
            ${prev
              ? html`<button
                  class="icon"
                  title="Move up"
                  ?disabled=${this._draftDirty}
                  @click=${() => this.move(turn, prev.id)}
                >↑</button>`
              : null}
            ${next
              ? html`<button
                  class="icon"
                  title="Move down"
                  ?disabled=${this._draftDirty}
                  @click=${() => this.move(turn, this._turns[index + 2]?.id ?? 0)}
                >↓</button>`
              : null}
            <button
              class="icon danger"
              title="Delete turn"
              ?disabled=${this._draftDirty}
              @click=${() => this.deleteTurn(turn)}
            >✕</button>
          </div>
        </div>
        ${reasoning
          ? html`<details class="thinking">
              <summary>thinking · ${reasoning.length} chars</summary>
              <div class="thinking-text">${reasoning}</div>
            </details>`
          : null}
        <inline-edit
          .value=${turn.text}
          .editable=${!this._draftDirty}
          @save=${(e: CustomEvent<{ text: string }>) => this.edit(turn, e.detail.text)}
        ></inline-edit>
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
