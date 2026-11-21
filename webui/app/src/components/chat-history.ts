import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store, swipeOriginalsForGroup } from "../state/store";
import { api } from "../api/client";
import { parseRoute, openWindowFor } from "../router";
import { confirmAction, promptText } from "./prompt-dialog";
import { sync } from "../state/sync";
import { publishChange } from "../state/changes";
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
import { layoutConfig, subscribeLayout } from "../state/layout";
import "./virtual-scroller";
import "./chat-turn-row";
import "./chat-image-row";
import "./image-inspector";
import "./last-reply";
import type { VirtualScroller, Key } from "./virtual-scroller";

/** One generation and its regenerated variants share a history row. */
interface ImageGroup {
  root: number;
  position: number;
  variants: ImageView[];
  index: number;
}

type ChatRow =
  | { kind: "turn"; turn: ChatTurn }
  | { kind: "image"; group: ImageGroup }
  | { kind: "tail"; turns: ChatTurn[]; images: ImageGroup[] };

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
    _atBottom: { state: true },
    _imagesCollapsed: { state: true },
    _variantPick: { state: true },
    _inspector: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
        position: relative;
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
        padding: 0 0 4px;
      }
      .tail last-reply {
        display: block;
      }
      .jump-latest {
        position: absolute;
        right: 14px;
        bottom: 10px;
        z-index: 2;
        border-radius: 999px;
        padding: 4px 12px;
        background: var(--panel-raised);
        border: 1px solid var(--accent);
        color: var(--accent);
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
      }
      .jump-latest:hover:not(:disabled) {
        background: var(--accent-soft);
      }
      @media (max-width: 720px) {
        :host {
          border-radius: 0;
          border-left: 0;
          border-right: 0;
        }
        .head {
          padding: 4px 6px;
        }
        .head .count {
          display: none;
        }
        .top-actions {
          gap: 0;
        }
        .top-actions .icon {
          padding: 0 8px;
          font-size: 15px;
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
  declare _atBottom: boolean;
  declare _imagesCollapsed: boolean;
  declare _variantPick: Record<number, number>;
  declare _inspector: ImageView | null;

  private unsubscribe?: () => void;
  private unsubscribeSelection?: () => void;
  private unsubscribeLayout?: () => void;
  private windowMode = parseRoute().windowKind !== null;
  private lastChatId: number | null = null;
  private lastTailId: number | null = null;
  private stickBottom = true;
  private pendingFocus: number | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this._selectionActive = false;
    this._selectedIds = new Set();
    this._atBottom = true;
    this._imagesCollapsed = layoutConfig().imagesCollapsed;
    this._variantPick = {};
    this._inspector = null;
    this.unsubscribe = store.subscribe(() => this.sync());
    this.unsubscribeSelection = subscribeSelection(() => this.syncSelection());
    this.unsubscribeLayout = subscribeLayout((cfg) => {
      this._imagesCollapsed = cfg.imagesCollapsed;
    });
    this.sync();
    this.syncSelection();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeSelection?.();
    this.unsubscribeLayout?.();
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
      this._atBottom = true;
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
    // Committed turns are never hidden while drafts/pending refresh: when any
    // draft exists the tail returns empty, so those rows stay in history, and
    // last-reply always renders a reserved tail group before drafts/pending.
    if (turns.length === 0) return [];
    if (Object.values(store.drafts).some((d) => d.total > 0)) return [];
    const last = turns[turns.length - 1];
    // A trailing user prompt is the tail only while idle. Once a reply is
    // being generated for it, the prompt belongs to history immediately and
    // the pending generation takes the tail row.
    if (last.role === "user") {
      const busy =
        store.generation.streaming ||
        Object.values(store.partyJobs).some((job) => job.state !== "done");
      return busy ? [] : [last];
    }
    if (last.role !== "assistant") return [];
    const meta = last.meta;
    // A committed greeting is the tail too (it is the only assistant left
    // after rewinding to the start); last-reply swipes its scenario greetings.
    if (meta?.owner_kind === "greeting" || meta?.source === "injected") return [last];
    if (meta?.system) return [];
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

  /** Collapses regenerated variants into one group per original image. */
  private imageGroups(turnIds: Set<number>, minPosition: number): ImageGroup[] {
    const byRoot = new Map<number, ImageView[]>();
    for (const img of store.images ?? []) {
      if (img.status === "cancelled") continue;
      const anchored = img.anchor_turn_id != null ? turnIds.has(img.anchor_turn_id) : img.position >= minPosition;
      if (!anchored) continue;
      const root = img.variant_of || img.id;
      const list = byRoot.get(root) ?? [];
      list.push(img);
      byRoot.set(root, list);
    }
    const groups: ImageGroup[] = [];
    for (const [root, list] of byRoot) {
      list.sort((a, b) => a.id - b.id);
      const picked = this._variantPick[root];
      let index = picked ? list.findIndex((img) => img.id === picked) : -1;
      if (index < 0) {
        // Default to the newest ready variant, else the newest row.
        index = list.map((img) => img.status === "ready").lastIndexOf(true);
        if (index < 0) index = list.length - 1;
      }
      const origin = list.find((img) => img.id === root) ?? list[0];
      groups.push({ root, position: origin.position, variants: list, index });
    }
    return groups.sort((a, b) => a.position - b.position || a.root - b.root);
  }

  private buildRows(): ChatRow[] {
    const turns = this._turns ?? [];
    const tail = this.tailTurns(turns);
    const tailIds = new Set(tail.map((turn) => turn.id));
    const historyTurns = turns.filter((turn) => !tailIds.has(turn.id));
    const minPosition = turns.length ? turns[0].position : Number.NEGATIVE_INFINITY;
    const turnIds = new Set(turns.map((turn) => turn.id));
    const images = this.imageGroups(turnIds, minPosition);
    // Images anchored to the reserved tail group belong after that reply, not
    // above it, so they render inside the tail block instead of the history
    // merge.
    const isTailImage = (group: ImageGroup) => {
      const origin = group.variants.find((img) => img.id === group.root) ?? group.variants[0];
      return origin.anchor_turn_id != null && tailIds.has(origin.anchor_turn_id);
    };
    const tailImages = images.filter(isTailImage);
    const historyImages = images.filter((group) => !isTailImage(group));
    const rows: ChatRow[] = [];
    let ti = 0;
    let ii = 0;
    while (ti < historyTurns.length || ii < historyImages.length) {
      const turn = historyTurns[ti];
      const image = historyImages[ii];
      if (turn && (!image || turn.position <= image.position)) {
        rows.push({ kind: "turn", turn });
        ti++;
      } else if (image) {
        rows.push({ kind: "image", group: image });
        ii++;
      }
    }
    if (tail.length > 0 || this.hasLiveTail()) {
      rows.push({ kind: "tail", turns: tail, images: tailImages });
    }
    return rows;
  }

  private rowKey = (row: ChatRow): Key => {
    if (row.kind === "turn") return `t:${row.turn.id}`;
    if (row.kind === "image") return `i:${row.group.root}`;
    return "tail";
  };

  private renderImageRow(group: ImageGroup) {
    const image = group.variants[group.index] ?? group.variants[0];
    return html`<chat-image-row
      .image=${image}
      .variants=${group.variants}
      .variantIndex=${group.index}
      .collapsed=${this._imagesCollapsed}
      @select-variant=${(e: CustomEvent<number>) => {
        this._variantPick = { ...this._variantPick, [group.root]: group.variants[e.detail]?.id ?? image.id };
        this._rows = this.buildRows();
      }}
      @inspect-image=${(e: CustomEvent<ImageView>) => (this._inspector = e.detail)}
      @regenerate-image=${(e: CustomEvent<ImageView>) => void this.retryImage(e.detail)}
      @delete-image=${(e: CustomEvent<ImageView>) => void this.deleteImage(e.detail)}
    ></chat-image-row>`;
  }

  private renderRow = (row: ChatRow) => {
    if (row.kind === "image") return this.renderImageRow(row.group);
    if (row.kind === "tail") return this.renderTail(row.turns, row.images);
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
      @open-turn-detail=${(e: CustomEvent<ChatTurn>) => this.openTurnDetail(e.detail)}
      @branch-turn=${(e: CustomEvent<ChatTurn>) => this.branch(e.detail)}
      @move-turn=${(e: CustomEvent<{ turn: ChatTurn; before: number }>) =>
        this.move(e.detail.turn, e.detail.before)}
      @delete-turn=${(e: CustomEvent<ChatTurn>) => this.deleteTurn(e.detail)}
      @save-turn=${(e: CustomEvent<{ turn: ChatTurn; text: string }>) =>
        this.edit(e.detail.turn, e.detail.text)}
    ></chat-turn-row>`;
  };

  private renderTail(turns: ChatTurn[], images: ImageGroup[]) {
    return html`
      <div class="tail">
        <last-reply
          .turns=${turns}
          .hideEmpty=${true}
          .compact=${true}
          .selectionMode=${this._selectionActive}
          .selectedIds=${[...this._selectedIds]}
          @select-turn=${(e: CustomEvent<ChatTurn>) => selectFrom(e.detail.id)}
          @swipe-turn=${(e: CustomEvent<ChatTurn>) => this.swipe(e.detail)}
          @swipe-greeting=${(e: CustomEvent<{ index: number }>) => this.swipeGreeting(e.detail.index)}
          @open-turn-detail=${(e: CustomEvent<ChatTurn>) => this.openTurnDetail(e.detail)}
          @continue-turn=${(e: CustomEvent<ChatTurn>) => this.continueMessage(e.detail)}
          @branch-turn=${(e: CustomEvent<ChatTurn>) => this.branch(e.detail)}
          @delete-turn=${(e: CustomEvent<ChatTurn>) => this.deleteTurn(e.detail)}
          @edit-turn=${(e: CustomEvent<{ turn: ChatTurn; text: string }>) =>
            this.edit(e.detail.turn, e.detail.text)}
        ></last-reply>
        ${images.map((group) => this.renderImageRow(group))}
      </div>
    `;
  }

  private async swipe(turn: ChatTurn): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || this._draftDirty || this._streaming) return;
    // Capture the committed group before the server reopens it as drafts so
    // the original stays visible while the new variant generates.
    const groupId = turn.meta?.group_id ?? "";
    store.captureSwipeOriginal(
      groupId || `turn:${turn.id}`,
      swipeOriginalsForGroup(this._turns ?? [], groupId, turn),
    );
    try {
      await regenerateTurn(chatId, turn.id);
    } catch (err) {
      store.clearSwipeOriginals();
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private openTurnDetail(turn: ChatTurn): void {
    const chatId = store.activeChatId;
    if (!chatId) return;
    openWindowFor("turn-detail", chatId, null, { turn: String(turn.id) });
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

  /** Selects another scenario first message for the committed greeting. */
  private async swipeGreeting(index: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || index < 0) return;
    try {
      const info = await api.chats.updateSettings(chatId, { greeting_index: index });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId });
      await store.refreshTurns();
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
      this._atBottom = true;
      setTimeout(() => scroller.scrollToBottom(), 0);
    }
  }

  private updateBottomState(): void {
    const scroller = this.renderRoot.querySelector("virtual-scroller") as VirtualScroller<ChatRow> | null;
    if (!scroller) return;
    this.stickBottom = scroller.isAtBottom(96);
    this._atBottom = this.stickBottom;
  }

  private onScrollEnd = (): void => this.updateBottomState();

  private onScrollIndex = (): void => this.updateBottomState();

  /** Jumps back to the newest turn when the reader scrolled up. */
  private jumpToLatest(): void {
    this.stickBottom = true;
    this._atBottom = true;
    const scroller = this.renderRoot.querySelector("virtual-scroller") as VirtualScroller<ChatRow> | null;
    scroller?.scrollToBottom();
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
    this._atBottom = true;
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
      await store.refreshTurns();
      await store.refreshDrafts();
      sync.post({ type: "TURN_UPDATE", chatId, payload: { turn: turn.id } });
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async branch(turn: ChatTurn): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || this._draftDirty) return;
    const suggested = `${store.chatInfo?.name ?? "chat"} · branch`;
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
    await store.refreshTurns();
    await store.refreshDrafts();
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
    await store.refreshTurns();
    await store.refreshDrafts();
  }

  private async deleteImage(image: ImageView): Promise<void> {
    if (!store.activeChatId || !(await confirmAction("Delete image", `Delete image #${image.id}?`, true, "Delete"))) return;
    await api.chats.deleteImage(store.activeChatId, image.id);
    await store.refreshImages();
  }

  /** Retry an errored image with the same prompt (a fresh roll). */
  private async retryImage(image: ImageView): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    try {
      await api.chats.regenerateImage(chatId, image.id, {});
      toast("image queued", "success");
      await store.refreshImages();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async onImageQueued(): Promise<void> {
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
      ${!this._atBottom && this._rows.length > 0
        ? html`<button class="jump-latest" title="Jump to the newest turn" @click=${this.jumpToLatest}>
            ↓ latest
          </button>`
        : null}
      ${this._inspector
        ? html`<image-inspector
            .image=${this._inspector}
            .chatId=${store.activeChatId}
            @image-queued=${() => void this.onImageQueued()}
            @image-deleted=${() => void store.refreshImages()}
            @close=${() => (this._inspector = null)}
          ></image-inspector>`
        : null}
    `;
  }
}

customElements.define("chat-history", ChatHistory);
