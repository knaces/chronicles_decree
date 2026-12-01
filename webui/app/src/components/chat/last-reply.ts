import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { turnStyles } from "./turn-styles";
import { store } from "../../state/store";
import { api } from "../../api/client";
import type { ChatTurn, PartyJob } from "../../api/types";
import { pendingBoxes } from "./last-reply-boxes";
import { renderPendingBoxes, renderTailTurns } from "./last-reply-views";

// Tail surface: the newest committed turn set plus live streaming/party
// boxes. Completed replies are committed immediately; drafts no longer exist.
export class LastReply extends LitElement {
  static properties = {
    turns: { attribute: false },
    hideEmpty: { type: Boolean },
    compact: { type: Boolean, reflect: true },
    selectionMode: { type: Boolean },
    selectedIds: { attribute: false },
    _jobs: { state: true },
    _streaming: { state: true },
    _buffer: { state: true },
    _error: { state: true },
    _greetings: { state: true },
    _greetingIndex: { state: true },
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
      .error {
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
  declare _jobs: Record<number, PartyJob>;
  declare _streaming: boolean;
  declare _buffer: string;
  declare _error: string;
  declare _greetings: string[];
  declare _greetingIndex: number;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this.turns = [];
    this.hideEmpty = false;
    this.compact = false;
    this.selectionMode = false;
    this.selectedIds = [];
    this._jobs = {};
    this._streaming = false;
    this._buffer = "";
    this._error = "";
    this._greetings = [];
    this._greetingIndex = 0;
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
    this._jobs = store.partyJobs;
    this._streaming = store.generation.streaming;
    this._buffer = store.generation.buffer;
    this._error = store.generation.error;
    this._greetings = store.chatInfo?.greetings ?? [];
    this._greetingIndex = store.chatInfo?.greeting_index ?? 0;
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

  /** Starts editing the committed turn hosted by the clicked action. */
  beginEdit(event: Event): void {
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    const view = el.closest("turn-view") as
      | (HTMLElement & { beginEdit?: () => void })
      | null;
    view?.beginEdit?.();
  }

  render() {
    const pending = pendingBoxes({
      jobs: this._jobs,
      streaming: this._streaming,
      buffer: this._buffer,
      reasoning: store.generation.reasoning ?? "",
      partyVisible: this.partyTextVisible(),
      memberName: (id) => store.memberName(id),
    });
    const tail = this.turns ?? [];
    if (pending.length === 0 && tail.length === 0) {
      return this.hideEmpty
        ? html``
        : html`<div class="empty">No current turn generation.</div>`;
    }
    return html`
      <div class="boxes">
        ${renderTailTurns(this, tail)} ${renderPendingBoxes(pending)}
      </div>
    `;
  }
}

customElements.define("last-reply", LastReply);
