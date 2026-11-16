import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { commitGroup, editDraft, selectDraft } from "../state/drafts";
import { regenerateDraft } from "../state/regenerate";
import { turnMetaLabel, reasoningOf } from "../state/turn-meta";
import { ownerLabel, formatTurnTime } from "../state/turn-format";
import type { ChatTurn, DraftState, PartyJob } from "../api/types";
import "./draft-carousel";
import "./rich-text";
import "./inline-edit";

interface DraftBox {
  draft: DraftState;
  name: string;
  editable: boolean;
  canRegenerate: boolean;
  reasoning: string;
}

interface PendingBox {
  key: string;
  name: string;
  text: string;
  state: string;
  reasoning?: string;
  error?: string;
}

// Tail surface: the newest assistant group plus live drafts/streaming.
// Rendered inside the chat-history scroller (as the last row) and in the
// `?window=last-reply` child window.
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
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        padding: 8px 0;
      }
      :host([compact]) {
        padding: 0;
      }
      :host([compact]) .box {
        padding: 6px 8px;
      }
      .boxes {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .box {
        background: var(--panel);
        border: 1px solid var(--border);
        border-left: 3px solid #6f86bf;
        border-radius: 8px;
        padding: 8px;
      }
      .box.party {
        border-left-color: #c58b3e;
      }
      .box.greeting {
        border-left-color: #9a7bd0;
      }
      .box.tail {
        border-left-color: #6fbf73;
      }
      .box.stale {
        opacity: 0.7;
      }
      .box.selectable {
        cursor: pointer;
      }
      .box.selectable:hover {
        outline: 1px dashed #d6a84b;
      }
      .box.selected {
        background: rgba(214, 168, 75, 0.12);
        border-color: #d6a84b;
      }
      .head {
        display: flex;
        gap: 8px;
        align-items: center;
        font-size: 12px;
        margin-bottom: 2px;
      }
      .name {
        font-weight: 600;
      }
      .id {
        font-size: 10px;
        color: var(--muted);
      }
      .state {
        color: var(--muted);
        font-size: 11px;
      }
      .stale {
        color: #d6a84b;
        font-size: 10px;
      }
      .spacer {
        flex: 1;
      }
      .regen {
        padding: 0 6px;
        line-height: 18px;
        font-size: 11px;
      }
      .error {
        color: var(--danger);
        font-size: 12px;
      }
      .empty {
        color: var(--muted);
        font-size: 12px;
        padding: 6px 8px;
      }
      .text {
        min-width: 0;
      }
      .thinking {
        margin: 2px 0 6px;
        border: 1px dashed var(--border);
        border-radius: 6px;
        padding: 2px 6px;
        font-size: 11px;
        color: var(--muted);
      }
      .thinking summary {
        cursor: pointer;
      }
      .thinking-text {
        white-space: pre-wrap;
        margin-top: 4px;
        max-height: 220px;
        overflow: auto;
        font-style: italic;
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
    this._drafts = store.drafts;
    this._groups = store.groups;
    this._jobs = store.partyJobs;
    this._streaming = store.generation.streaming;
    this._buffer = store.generation.buffer;
    this._error = store.generation.error;
  }

  private draftBoxes(): DraftBox[] {
    const groupOrder = new Map(this._groups.map((g, i) => [g.group_id, i]));
    return Object.values(this._drafts)
      .filter((d) => d.total > 0)
      .sort((a, b) => {
        const ga = groupOrder.get(a.group_id) ?? 0;
        const gb = groupOrder.get(b.group_id) ?? 0;
        if (ga !== gb) return ga - gb;
        if (a.position !== b.position) return a.position - b.position;
        return a.slot.localeCompare(b.slot);
      })
      .map((draft) => ({
        draft,
        name: draft.kind === "greeting"
          ? "Greeting"
          : draft.owner_kind === "party"
            ? store.memberName(draft.owner_member ?? 0)
            : "Universe",
        editable: true,
        canRegenerate: draft.can_regenerate,
        reasoning: (draft.reasons?.[draft.index] ?? reasoningOf(draft.meta)).trim(),
      }));
  }

  private pendingBoxes(): PendingBox[] {
    const out: PendingBox[] = [];
    const hasMain = Object.values(this._drafts).some((d) => d.kind === "reply");
    if (this._streaming && !hasMain) {
      out.push({
        key: "main",
        name: "Universe",
        text: this._buffer,
        state: "generating",
        reasoning: (store.generation.reasoning ?? "").trim(),
      });
    }
    for (const [key, job] of Object.entries(this._jobs)) {
      if (job.state === "done") continue;
      const member = Number(key);
      const hasDraft = Object.values(this._drafts).some(
        (d) => d.kind === "party" && d.owner_member === member,
      );
      if (hasDraft) continue;
      out.push({
        key: `job:${member}`,
        name: store.memberName(member),
        text: job.text,
        state: job.state,
        reasoning: (job.reasoning ?? "").trim(),
        error: job.error,
      });
    }
    return out;
  }

  private canSwipe(turn: ChatTurn): boolean {
    if (turn.role !== "assistant") return false;
    const meta = turn.meta;
    if (!meta) return true;
    if (meta.system || meta.source === "injected" || meta.owner_kind === "greeting") return false;
    return true;
  }

  private identifier(draft: DraftState): string {
    const parts = [draft.slot];
    const label = turnMetaLabel(draft.meta);
    if (label) parts.push(label);
    if (draft.anchor_turn_id) parts.push(`after #${draft.anchor_turn_id}`);
    if (draft.stale) parts.push("stale");
    return parts.join(" · ");
  }

  private async select(draft: DraftState, index: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    await selectDraft(chatId, draft.draft_key, index);
  }

  private async edit(draft: DraftState, text: string): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    await editDraft(chatId, draft.draft_key, draft.index, text);
  }

  private async commit(draft: DraftState): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    await commitGroup(chatId, draft.group_id, true);
  }

  private async regenerate(draft: DraftState): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !draft.can_regenerate) return;
    await regenerateDraft(chatId, draft.draft_key);
  }

  private emit(name: string, turn: ChatTurn): void {
    this.dispatchEvent(
      new CustomEvent<ChatTurn>(name, { detail: turn, bubbles: true, composed: true }),
    );
  }

  /** Starts editing the box that hosts the clicked header button. */
  private beginEdit(event: Event): void {
    const box = (event.currentTarget as HTMLElement | null)?.closest(".box");
    const target = box?.querySelector("draft-carousel, inline-edit") as
      | (HTMLElement & { beginEdit?: () => void })
      | null;
    target?.beginEdit?.();
  }

  render() {
    const drafts = this.draftBoxes();
    const pending = this.pendingBoxes();
    // The committed newest group is the tail only when nothing is open;
    // open drafts represent that group and the committed rows are gone.
    const tail = drafts.length === 0 && pending.length === 0 ? this.turns ?? [] : [];
    if (drafts.length === 0 && pending.length === 0 && tail.length === 0) {
      return this.hideEmpty
        ? html``
        : html`<div class="empty">No current turn generation.</div>`;
    }
    return html`
      <div class="boxes">
        ${pending.map(
          (box) => html`
            <div class="box">
              <div class="head">
                <span class="name">${box.name}</span>
                <span class="id">pending</span>
                <span class="state">${box.state}</span>
              </div>
              ${box.error ? html`<div class="error">${box.error}</div>` : null}
              ${box.reasoning
                ? html`<details class="thinking" open>
                    <summary>thinking · ${box.reasoning.length} chars</summary>
                    <div class="thinking-text">${box.reasoning}</div>
                  </details>`
                : null}
              <div class="text"><rich-text .text=${box.text}></rich-text></div>
            </div>
          `,
        )}
        ${drafts.map(
          (box) => html`
            <div class="box ${box.draft.kind === "greeting" ? "greeting" : box.draft.owner_kind === "party" ? "party" : ""} ${box.draft.stale ? "stale" : ""}">
              <div class="head">
                <span class="name">${box.name}</span>
                <span class="id">${this.identifier(box.draft)}</span>
                <span class="state">${box.draft.dirty ? "transient" : "ready"}</span>
                <span class="spacer"></span>
                <button class="regen" title="Edit this draft" @click=${this.beginEdit}>edit</button>
                ${box.canRegenerate
                  ? html`<button
                      class="regen"
                      ?disabled=${this._streaming}
                      title="regenerate this draft"
                      @click=${() => this.regenerate(box.draft)}
                    >regen</button>`
                  : null}
              </div>
              ${this._error && box.draft.kind === "reply"
                ? html`<div class="error">${this._error}</div>`
                : null}
              ${box.reasoning
                ? html`<details class="thinking">
                    <summary>thinking · ${box.reasoning.length} chars</summary>
                    <div class="thinking-text">${box.reasoning}</div>
                  </details>`
                : null}
              <draft-carousel
                .draft=${box.draft}
                .text=${box.draft.variants[box.draft.index] ?? ""}
                .busy=${this._streaming}
                .editable=${box.editable}
                .hideAction=${true}
                @select=${(e: CustomEvent<number>) => this.select(box.draft, e.detail)}
                @commit=${() => this.commit(box.draft)}
                @edit=${(e: CustomEvent<{ text: string }>) => this.edit(box.draft, e.detail.text)}
              ></draft-carousel>
            </div>
          `,
        )}
        ${tail.map((turn) => {
          const reasoning = reasoningOf(turn.meta);
          const selected = this.selectionMode && (this.selectedIds ?? []).includes(turn.id);
          return html`
            <div
              class="box tail ${turn.member !== null && turn.member > 0 ? "party" : ""} ${this.selectionMode ? "selectable" : ""} ${selected ? "selected" : ""}"
              @click=${this.selectionMode
                ? () => this.emit("select-turn", turn)
                : undefined}
            >
              <div class="head">
                <span class="name">#${turn.id}: ${ownerLabel(turn)}</span>
                <span class="state">- ${formatTurnTime(turn.ts)}</span>
                <span class="spacer"></span>
                ${this.selectionMode
                  ? html`<span class="state">${selected ? "selected" : "click to select"}</span>`
                  : html`
                <button class="regen" title="Edit this turn" @click=${this.beginEdit}>edit</button>
                ${this.canSwipe(turn)
                  ? html`<button
                      class="regen"
                      title="Swipe: regenerate alternatives for this message (the reply is left out of the prompt)"
                      ?disabled=${this._streaming}
                      @click=${() => this.emit("swipe-turn", turn)}
                    >swipe</button>`
                  : null}
                <button
                  class="regen"
                  title="New message: generate another reply with this one kept in context"
                  ?disabled=${this._streaming}
                  @click=${() => this.emit("continue-turn", turn)}
                >new message</button>
                <button
                  class="regen"
                  title="Branch chat from this turn"
                  ?disabled=${this._streaming}
                  @click=${() => this.emit("branch-turn", turn)}
                >branch</button>
                <button
                  class="regen"
                  title="Delete turn"
                  ?disabled=${this._streaming}
                  @click=${() => this.emit("delete-turn", turn)}
                >delete</button>
                  `}
              </div>
              ${reasoning
                ? html`<details class="thinking">
                    <summary>thinking · ${reasoning.length} chars</summary>
                    <div class="thinking-text">${reasoning}</div>
                  </details>`
                : null}
              <div class="text">
                <inline-edit
                  .value=${turn.text}
                  .editable=${!this._streaming && !this.selectionMode}
                  .hideAction=${true}
                  @save=${(e: CustomEvent<{ text: string }>) =>
                    this.dispatchEvent(new CustomEvent("edit-turn", {
                      detail: { turn, text: e.detail.text },
                      bubbles: true,
                      composed: true,
                    }))}
                ></inline-edit>
              </div>
            </div>
          `;
        })}
      </div>
    `;
  }
}

customElements.define("last-reply", LastReply);
