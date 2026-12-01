import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { turnStyles } from "./turn-styles";
import { chatSync } from "../../state/chat-sync";
import { store } from "../../state/store";
import { api } from "../../api/client";
import { regenerateTurn } from "../../state/regenerate";
import { toast } from "../../state/toast";
import { errorMessage } from "../../api/errors";
import type { SyncSlot } from "../../api/types";
import "../ui/ui-rich-text";

// One current-turn slot. It subscribes to its own key, so a delta in the main
// reply never re-renders a party row and vice versa.
export class CurrentTurnSlot extends LitElement {
  static properties = {
    slotKey: { attribute: "slot-key" },
    _editing: { state: true },
    _draft: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    turnStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .slot {
        padding: 5px 8px 7px;
        margin: 4px 8px;
        border-left: 3px solid var(--border);
        border-radius: 0 4px 4px 0;
        min-width: 0;
        background: rgba(255, 255, 255, 0.012);
      }
      .slot.user {
        border-left-color: var(--accent);
      }
      .slot.assistant {
        border-left-color: var(--success);
      }
      .slot.party {
        border-left-color: #c58b3e;
      }
      .slot.universe {
        border-left-color: #6f86bf;
      }
      .slot.greeting {
        border-left-color: #9a7bd0;
      }
      .slot.pending {
        border-left-style: dashed;
      }
      .head {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        font-size: var(--font-hint);
        color: var(--muted);
        min-height: 20px;
        margin-bottom: 3px;
      }
      .owner {
        color: var(--fg);
        font-weight: 600;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .badge {
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 0 6px;
        line-height: 15px;
      }
      .badge.live {
        color: var(--accent);
        border-color: var(--accent);
      }
      .badge.error {
        color: var(--danger);
        border-color: var(--danger);
      }
      .waiting {
        color: var(--muted);
        font-size: var(--font-label);
        font-style: italic;
        padding: 2px 0 4px;
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
        padding: 2px 0 4px;
      }
      .thinking {
        margin: 2px 0 4px;
        border: 1px dashed var(--border);
        border-radius: var(--radius);
        padding: 2px 6px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .thinking-text {
        white-space: pre-wrap;
        margin-top: 4px;
        max-height: 220px;
        overflow: auto;
        font-style: italic;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 2px;
        align-items: center;
        justify-content: flex-end;
        margin-top: 2px;
      }
      .actions button {
        padding: 0 6px;
        line-height: 18px;
        font-size: var(--font-hint);
        border-color: transparent;
        background: transparent;
        color: var(--muted);
      }
      .actions button:hover:not(:disabled) {
        color: var(--accent);
        border-color: var(--border);
      }
      .actions .danger:hover:not(:disabled) {
        color: var(--danger);
        border-color: var(--danger);
      }
      .editor {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .editor textarea {
        min-height: 68px;
        resize: vertical;
      }
      .editor .buttons {
        display: flex;
        gap: 4px;
        justify-content: flex-end;
      }
    `,
  ];

  declare slotKey: string;
  declare _editing: boolean;
  declare _draft: string;
  declare _busy: boolean;

  private current: SyncSlot | null = null;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this.slotKey = "";
    this._editing = false;
    this._draft = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.bind();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  protected willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("slotKey")) this.bind();
    const slot = this.slotKey ? chatSync.slot(this.slotKey) : undefined;
    // Clone the slice so Lit sees a new object; the store mutates candidates
    // in place to keep wire-order appends cheap.
    this.current = slot
      ? { ...slot, candidates: slot.candidates.map((candidate) => ({ ...candidate })) }
      : null;
  }

  private bind(): void {
    this.unsubscribe?.();
    this.unsubscribe = chatSync.subscribeSlot(this.slotKey, () => this.requestUpdate());
  }

  private name(slot: SyncSlot): string {
    if (slot.key === "greeting") return "Greeting";
    if (slot.key === "user") return store.memberName(0);
    if (slot.member > 0) return store.memberName(slot.member);
    if (slot.key.startsWith("universe")) return "Universe";
    if (slot.key.startsWith("party")) return "Party";
    return "Universe";
  }

  private kind(slot: SyncSlot): string {
    if (slot.key === "user") return "user";
    if (slot.key === "greeting") return "greeting";
    if (slot.key.startsWith("party")) return "party";
    if (slot.key.startsWith("universe")) return "universe";
    return "assistant";
  }

  private isCommittedGreeting(slot: SyncSlot): boolean {
    return slot.key === "greeting" && slot.committed > 0;
  }

  private greetingIndex(): number {
    return store.chatInfo?.greeting_index ?? 0;
  }

  private greetingTotal(): number {
    return store.chatInfo?.greetings?.length ?? 0;
  }

  private selectableCount(slot: SyncSlot): number {
    if (this.isCommittedGreeting(slot)) return this.greetingTotal();
    return slot.candidates.length;
  }

  private selectedIndex(slot: SyncSlot): number {
    if (this.isCommittedGreeting(slot)) return this.greetingIndex();
    return slot.index;
  }

  private beginEdit(): void {
    const slot = this.current;
    if (!slot) return;
    const candidate = slot.candidates[slot.index] ?? slot.candidates[0];
    this._draft = candidate?.text ?? "";
    this._editing = true;
  }

  private cancelEdit(): void {
    this._editing = false;
    this._draft = "";
  }

  private async saveEdit(): Promise<void> {
    const slot = this.current;
    const chatId = store.activeChatId;
    const text = this._draft.trim();
    if (!slot || !chatId || !text) return;
    this._busy = true;
    try {
      if (slot.committed > 0) {
        await api.chats.editTurn(chatId, slot.committed, text);
      }
      this._editing = false;
      this._draft = "";
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      this._busy = false;
    }
  }

  private async selectCandidate(slot: SyncSlot, delta: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    this._busy = true;
    try {
      if (this.isCommittedGreeting(slot)) {
        const total = this.greetingTotal();
        if (total < 2) return;
        const next = (this.greetingIndex() + delta + total) % total;
        const info = await api.chats.updateSettings(chatId, { greeting_index: next });
        store.setChatInfo(info);
        return;
      }
      const total = slot.candidates.length;
      if (total < 2) return;
      const next = (slot.index + delta + total) % total;
      await api.chats.selectSyncCandidate(chatId, slot.key, slot.candidates[next].id);
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      this._busy = false;
    }
  }

  private async swipe(slot: SyncSlot): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || slot.committed < 1 || slot.key === "greeting") return;
    this._busy = true;
    try {
      await regenerateTurn(chatId, slot.committed);
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      this._busy = false;
    }
  }

  render() {
    const slot = this.current;
    if (!slot) return html``;
    const candidate = slot.candidates[slot.index] ?? slot.candidates[0];
    const text = candidate?.text ?? "";
    const reasoning = candidate?.reasoning ?? "";
    const kind = this.kind(slot);
    const pending = slot.pending && !text;
    const total = this.selectableCount(slot);
    const index = this.selectedIndex(slot);
    const canEdit = slot.committed > 0 && !slot.pending;
    const canSwipe = slot.committed > 0 && slot.key !== "greeting" && slot.key !== "user" && !slot.locked;
    return html`
      <div class="slot ${kind} ${slot.pending ? "pending" : ""}" data-slot=${slot.key}>
        <div class="head">
          <span class="owner">${this.name(slot)}</span>
          ${slot.committed
            ? html`<span>#${slot.committed}</span>`
            : html`<span class="badge live">pending</span>`}
          ${total > 1 ? html`<span>${index + 1}/${total}</span>` : null}
          ${slot.locked ? html`<span class="badge">locked</span>` : null}
          ${slot.error ? html`<span class="badge error">error</span>` : null}
        </div>
        ${this._editing
          ? html`
              <div class="editor">
                <textarea
                  .value=${this._draft}
                  @input=${(e: Event) => (this._draft = (e.target as HTMLTextAreaElement).value)}
                ></textarea>
                <div class="buttons">
                  <button ?disabled=${this._busy} @click=${this.cancelEdit}>cancel</button>
                  <button ?disabled=${this._busy || !this._draft.trim()} @click=${this.saveEdit}>save</button>
                </div>
              </div>
            `
          : html`
              ${reasoning
                ? html`<details class="thinking">
                    <summary>thinking · ${reasoning.length} chars</summary>
                    <div class="thinking-text">${reasoning}</div>
                  </details>`
                : null}
              ${text
                ? html`<rich-text .text=${text}></rich-text>`
                : pending
                  ? html`<div class="waiting">generating…</div>`
                  : null}
            `}
        ${slot.error ? html`<div class="error">${slot.error}</div>` : null}
        <div class="actions">
          ${total > 1
            ? html`
                <button ?disabled=${this._busy} title="Previous candidate" @click=${() => this.selectCandidate(slot, -1)}>‹</button>
                <button ?disabled=${this._busy} title="Next candidate" @click=${() => this.selectCandidate(slot, 1)}>›</button>
              `
            : null}
          ${canSwipe
            ? html`<button class="danger" ?disabled=${this._busy} title="Regenerate this reply" @click=${() => this.swipe(slot)}>swipe</button>`
            : null}
          ${canEdit && !this._editing
            ? html`<button ?disabled=${this._busy} title="Edit this message" @click=${this.beginEdit}>edit</button>`
            : null}
        </div>
      </div>
    `;
  }
}

customElements.define("current-turn-slot", CurrentTurnSlot);
