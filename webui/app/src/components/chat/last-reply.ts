import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { turnStyles } from "./turn-styles";
import { store } from "../../state/store";
import { commitGroup, editDraft, selectDraft } from "../../state/drafts";
import { regenerateDraft } from "../../state/regenerate";
import { openWindowFor } from "../../router";
import { api } from "../../api/client";
import type { ChatTurn, DraftState, PartyJob } from "../../api/types";
import {
  draftBoxes,
  originalBoxes,
  pendingBoxes,
} from "./last-reply-boxes";
import {
  renderDraftBoxes,
  renderPendingBoxes,
  renderSwipeOriginals,
  renderTailTurns,
} from "./last-reply-views";

// Tail surface: the newest committed assistant group, then any open draft
// groups, then live streaming/party boxes. Committed turns are rendered before
// drafts/pending rather than being replaced by them, so a post never vanishes
// while the next refresh is in flight.
export class LastReply extends LitElement {
  static properties = {
    turns: { attribute: false },
    hideEmpty: { type: Boolean },
    compact: { type: Boolean, reflect: true },
    selectionMode: { type: Boolean },
    selectedIds: { attribute: false },
    _drafts: { state: true },
    _groups: { state: true },
    _jobs: { state: true },
    _streaming: { state: true },
    _buffer: { state: true },
    _error: { state: true },
    _greetings: { state: true },
    _greetingIndex: { state: true },
    _swipeOriginals: { state: true },
  };

  static styles = [
    sharedStyles,
    turnStyles,
    css`
      :host {
        display: block;
        padding: 6px 0;
      }
      :host([compact]) {
        padding: 0;
      }
      .boxes {
        display: flex;
        flex-direction: column;
      }
      .regen-row {
        display: flex;
        flex-wrap: wrap;
        gap: 2px;
        align-items: center;
        justify-content: flex-end;
      }
      .regen {
        padding: 0 6px;
        line-height: 18px;
        font-size: var(--font-hint);
        border-color: transparent;
        background: transparent;
        color: var(--muted);
      }
      .regen:hover:not(:disabled) {
        color: var(--accent);
        border-color: var(--border);
      }
      .regen.danger:hover:not(:disabled) {
        color: var(--danger);
        border-color: var(--danger);
      }
      .greeting-index {
        font-size: var(--font-hint);
        color: var(--muted);
        font-variant-numeric: tabular-nums;
        padding: 0 2px;
      }
      .selection-hint {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .empty-hint {
        color: var(--muted);
        font-size: var(--font-label);
        font-style: italic;
        padding: 0 2px 4px;
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
      }
      .empty {
        color: var(--muted);
        font-size: var(--font-label);
        padding: 6px 8px;
      }
      .typing {
        display: inline-flex;
        gap: 3px;
        align-items: center;
        padding: 4px 0;
      }
      .typing span {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: var(--muted);
        animation: pulse 1.1s ease-in-out infinite;
      }
      .typing span:nth-child(2) {
        animation-delay: 0.15s;
      }
      .typing span:nth-child(3) {
        animation-delay: 0.3s;
      }
      @keyframes pulse {
        0%,
        100% {
          opacity: 0.25;
          transform: translateY(0);
        }
        50% {
          opacity: 1;
          transform: translateY(-2px);
        }
      }
    `,
  ];

  declare turns: ChatTurn[];
  declare hideEmpty: boolean;
  declare compact: boolean;
  declare selectionMode: boolean;
  declare selectedIds: number[];
  declare _drafts: Record<string, DraftState>;
  declare _groups: typeof store.groups;
  declare _jobs: Record<number, PartyJob>;
  declare _streaming: boolean;
  declare _buffer: string;
  declare _error: string;
  declare _greetings: string[];
  declare _greetingIndex: number;
  declare _swipeOriginals: Record<string, ChatTurn[]>;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this.turns = [];
    this.hideEmpty = false;
    this.compact = false;
    this.selectionMode = false;
    this.selectedIds = [];
    this._drafts = {};
    this._groups = [];
    this._jobs = {};
    this._streaming = false;
    this._buffer = "";
    this._error = "";
    this._greetings = [];
    this._greetingIndex = 0;
    this._swipeOriginals = {};
  }

  private readonly onTurnEditing = (e: Event): void => {
    const detail = (e as CustomEvent<{ turn: ChatTurn; editing: boolean }>).detail;
    const chatId = store.activeChatId;
    if (!chatId || !detail?.turn) return;
    void api.chats
      .setTurnEditing(chatId, detail.turn.id, detail.editing)
      .catch((err) => console.warn("edit lease:", err));
  };

  connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener("turn-editing-change", this.onTurnEditing);
    this.unsubscribe = store.subscribe(() => this.sync());
    this.sync();
  }

  disconnectedCallback(): void {
    this.removeEventListener("turn-editing-change", this.onTurnEditing);
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private sync(): void {
    this._drafts = store.drafts;
    this._groups = store.groups;
    this._jobs = store.partyJobs;
    this._streaming = store.generation.streaming;
    this._buffer = store.generation.buffer;
    this._error = store.generation.error;
    this._greetings = store.chatInfo?.greetings ?? [];
    this._greetingIndex = store.chatInfo?.greeting_index ?? 0;
    this._swipeOriginals = store.swipeOriginals ?? {};
  }

  /** Party text renders in the tail unless the chat reads it in the panel. */
  private partyTextVisible(): boolean {
    return (store.partySettings?.display ?? "both") !== "panel";
  }

  /** Cycles the committed greeting through the scenario's first messages. */
  swipeGreeting(delta: number): void {
    const total = this._greetings.length;
    if (total < 2) return;
    const current = this._greetingIndex >= 0 ? this._greetingIndex : 0;
    const index = (current + delta + total) % total;
    this.dispatchEvent(
      new CustomEvent<{ index: number }>("swipe-greeting", {
        detail: { index },
        bubbles: true,
        composed: true,
      }),
    );
  }

  async select(draft: DraftState, index: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    await selectDraft(chatId, draft.draft_key, index);
  }

  async edit(draft: DraftState, text: string): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    await editDraft(chatId, draft.draft_key, draft.index, text);
  }

  async commit(draft: DraftState): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    await commitGroup(chatId, draft.group_id, true);
  }

  async regenerate(draft: DraftState): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !draft.can_regenerate) return;
    await regenerateDraft(chatId, draft.draft_key);
  }

  /** Opens the detail inspector for a transient draft (prompt metadata). */
  openDraftDetail(draft: DraftState): void {
    const chatId = store.activeChatId;
    if (!chatId) return;
    openWindowFor("turn-detail", chatId, null, { draft: draft.draft_key });
  }

  emit(name: string, turn: ChatTurn): void {
    this.dispatchEvent(
      new CustomEvent<ChatTurn>(name, { detail: turn, bubbles: true, composed: true }),
    );
  }

  /** Inline-edit save from a committed tail turn. */
  saveTurn(detail: { turn: ChatTurn; text: string }): void {
    this.dispatchEvent(
      new CustomEvent("edit-turn", { detail, bubbles: true, composed: true }),
    );
  }

  /** Starts editing the committed turn or draft hosted by the clicked action. */
  beginEdit(event: Event): void {
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    const view = el.closest("turn-view") as
      | (HTMLElement & { beginEdit?: () => void })
      | null;
    if (view) {
      view.beginEdit?.();
      return;
    }
    const box = el.closest(".turn");
    const carousel = box?.querySelector("draft-carousel") as
      | (HTMLElement & { beginEdit?: () => void })
      | null;
    carousel?.beginEdit?.();
  }

  render() {
    const drafts = draftBoxes(this._drafts, this._groups, this.partyTextVisible(), (id) =>
      store.memberName(id),
    );
    const pending = pendingBoxes({
      drafts: this._drafts,
      jobs: this._jobs,
      streaming: this._streaming,
      buffer: this._buffer,
      reasoning: store.generation.reasoning ?? "",
      partyVisible: this.partyTextVisible(),
      memberName: (id) => store.memberName(id),
    });
    const originals = originalBoxes(this.turns ?? [], this._groups, this._swipeOriginals ?? {});
    // Drafts replace committed turns only for the same group (regeneration);
    // everything else stays visible, including while the next reply streams.
    const draftGroups = new Set(drafts.map((box) => box.draft.group_id).filter(Boolean));
    const tail = (this.turns ?? []).filter(
      (turn) => !(turn.meta?.group_id && draftGroups.has(turn.meta.group_id)),
    );
    if (drafts.length === 0 && pending.length === 0 && tail.length === 0 && originals.length === 0) {
      return this.hideEmpty
        ? html``
        : html`<div class="empty">No current turn generation.</div>`;
    }
    return html`
      <div class="boxes">
        ${renderTailTurns(this, tail)} ${renderSwipeOriginals(originals)}
        ${renderDraftBoxes(this, drafts)} ${renderPendingBoxes(pending)}
      </div>
    `;
  }
}

customElements.define("last-reply", LastReply);