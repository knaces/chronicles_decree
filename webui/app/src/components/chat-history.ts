import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { parseRoute } from "../router";
import { confirmAction, promptText } from "./prompt-dialog";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { regenerateTurn, continueTurn } from "../state/regenerate";
import {
  cancelSelection,
  selectFrom,
  selectedTurnIds,
  selectionState,
  subscribeSelection,
} from "../state/selection";
import type { ChatTurn, ImageView } from "../api/types";
import "./virtual-scroller";
import "./chat-turn-row";
import "./chat-image-row";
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
    _selectionActive: { state: true },
    _selectedIds: { state: true },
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
      .select-bar {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 4px 8px;
        font-size: 11px;
        color: #d6a84b;
        background: rgba(214, 168, 75, 0.08);
        border-bottom: 1px solid var(--border);
      }
      .select-bar span {
        flex: 1;
        min-width: 0;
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
      .tail {
        padding: 0 8px 4px;
      }
      .tail last-reply {
        display: block;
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
  declare _selectionActive: boolean;
  declare _selectedIds: Set<number>;

  private unsubscribe?: () => void;
  private unsubscribeSelection?: () => void;
  private windowMode = parseRoute().windowKind !== null;
  private lastChatId: number | null = null;
  private lastTailId: number | null = null;
  private stickBottom = true;
  private pendingFocus: number | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this._selectionActive = false;
    this._selectedIds = new Set();
    this.unsubscribe = store.subscribe(() => this.sync());
    this.unsubscribeSelection = subscribeSelection(() => this.syncSelection());
    this.sync();
    this.syncSelection();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeSelection?.();
    super.disconnectedCallback();
  }

  private syncSelection(): void {
    const state = selectionState();
    this._selectionActive = state.active;
    this._selectedIds = state.active ? selectedTurnIds(this._turns ?? []) : new Set();
    this._rows = this.buildRows();
    this.requestUpdate();
  }

  private sync(): void {
    const chatChanged = store.activeChatId !== this.lastChatId;
    if (chatChanged) {
      this.lastChatId = store.activeChatId;
      this.stickBottom = true;
      this.lastTailId = null;
      this.pendingFocus = null;
      if (selectionState().active) cancelSelection();
    }
    const focusChanged = store.focusedTurnId !== this._focusedTurnId;
    this._turns = store.turns;
    this._draftDirty = Object.values(store.drafts).some((d) => d.dirty && d.total > 0);
    this._streaming = store.generation.streaming;
    this._buffer = store.generation.buffer;
    this._focusedTurnId = store.focusedTurnId;
    if (selectionState().active) {
      this._selectedIds = selectedTurnIds(this._turns);
    }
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
    if (row.kind === "image") {
      return html`<chat-image-row
        .image=${row.image}
        @delete-image=${(e: CustomEvent<ImageView>) => void this.deleteImage(e.detail)}
      ></chat-image-row>`;
    }
    if (row.kind === "tail") return this.renderTail(row.turns);
    const index = this._turns.findIndex((turn) => turn.id === row.turn.id);
    const prevId = index > 0 ? this._turns[index - 1].id : 0;
    const next = index >= 0 ? this._turns[index + 1] : undefined;
    const downBefore = next ? (this._turns[index + 2]?.id ?? 0) : -1;
    return html`<chat-turn-row
      .turn=${row.turn}
      .prevId=${prevId}
      .downBefore=${downBefore}
      .focused=${row.turn.id === this._focusedTurnId}
      .draftDirty=${this._draftDirty}
      .selectionMode=${this._selectionActive}
      .selected=${this._selectedIds.has(row.turn.id)}
      @select-turn=${(e: CustomEvent<ChatTurn>) => selectFrom(e.detail.id)}
      @branch-turn=${(e: CustomEvent<ChatTurn>) => this.branch(e.detail)}
      @move-turn=${(e: CustomEvent<{ turn: ChatTurn; before: number }>) =>
        this.move(e.detail.turn, e.detail.before)}
      @delete-turn=${(e: CustomEvent<ChatTurn>) => this.deleteTurn(e.detail)}
      @save-turn=${(e: CustomEvent<{ turn: ChatTurn; text: string }>) =>
        this.edit(e.detail.turn, e.detail.text)}
    ></chat-turn-row>`;
  };

  private renderTail(turns: ChatTurn[]) {
    return html`
      <div class="tail">
        <last-reply
          .turns=${turns}
          hide-empty
          .compact=${true}
          .selectionMode=${this._selectionActive}
          .selectedIds=${[...this._selectedIds]}
          @select-turn=${(e: CustomEvent<ChatTurn>) => selectFrom(e.detail.id)}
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
      ${this._selectionActive
        ? html`<div class="select-bar">
            <span>
              Click the first post to delete — everything through the last reply is removed${this._selectedIds.size ? ` (${this._selectedIds.size} selected)` : ""}.
            </span>
            <button @click=${cancelSelection}>cancel</button>
          </div>`
        : null}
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
