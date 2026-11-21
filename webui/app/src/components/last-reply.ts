import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { turnStyles } from "./turn-styles";
import { store } from "../state/store";
import { commitGroup, editDraft, selectDraft } from "../state/drafts";
import { regenerateDraft } from "../state/regenerate";
import { turnMetaLabel, reasoningOf } from "../state/turn-meta";
import { openWindowFor } from "../router";
import type { ChatTurn, DraftState, PartyJob } from "../api/types";
import "./turn-view";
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
  role: "assistant" | "party";
  text: string;
  state: string;
  reasoning?: string;
  error?: string;
}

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
    this._greetings = store.chatInfo?.greetings ?? [];
    this._greetingIndex = store.chatInfo?.greeting_index ?? 0;
    this._swipeOriginals = store.swipeOriginals ?? {};
  }

  /** Party text renders in the tail unless the chat reads it in the panel. */
  private partyTextVisible(): boolean {
    return (store.partySettings?.display ?? "both") !== "panel";
  }

  private draftBoxes(): DraftBox[] {
    const groupOrder = new Map(this._groups.map((g, i) => [g.group_id, i]));
    return Object.values(this._drafts)
      .filter((d) => d.total > 0 && !d.pending)
      .filter((d) => this.partyTextVisible() || d.owner_kind !== "party")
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
    const drafts = Object.values(this._drafts);
    const hasMain = drafts.some((d) => d.kind === "reply");
    if (this._streaming && !hasMain) {
      out.push({
        key: "main",
        name: "Universe",
        role: "assistant",
        text: this._buffer,
        state: "generating",
        reasoning: (store.generation.reasoning ?? "").trim(),
      });
    } else if (
      !hasMain &&
      this._buffer.trim() !== "" &&
      Object.values(this._jobs).some((job) => job.state !== "done")
    ) {
      // The main draft exists on the server but the draft refresh has not
      // landed yet. Keep its text in place so party boxes render after the
      // universe reply instead of jumping above it.
      out.push({
        key: "main-ready",
        name: "Universe",
        role: "assistant",
        text: this._buffer,
        state: "ready",
      });
    }
    // Pending drafts reserve their ordered slot before a party/universe call
    // starts. Render them as placeholders and borrow the live party job text
    // so streaming never hides behind an empty reserved row.
    const reserved = new Set<number>();
    const placeholders = drafts
      .filter((d) => d.pending)
      .sort((a, b) => {
        if (a.position !== b.position) return a.position - b.position;
        return a.slot.localeCompare(b.slot);
      });
    for (const draft of placeholders) {
      if (draft.kind === "party") {
        if (!this.partyTextVisible()) continue;
        const member = draft.owner_member ?? 0;
        if (member <= 0) continue;
        reserved.add(member);
        const job = this._jobs[member];
        out.push({
          key: draft.draft_key,
          name: store.memberName(member),
          role: "party",
          text: job?.text ?? "",
          state: job?.state ?? "queued",
          reasoning: (job?.reasoning ?? "").trim(),
          error: job?.error,
        });
        continue;
      }
      // Universe reactions stream without a member id, so the placeholder
      // shows progress until the finished draft replaces it.
      out.push({
        key: draft.draft_key,
        name: "Universe",
        role: "assistant",
        text: "",
        state: "generating",
      });
    }
    for (const [key, job] of Object.entries(this._jobs)) {
      if (!this.partyTextVisible()) break;
      if (job.state === "done") continue;
      const member = Number(key);
      if (!Number.isFinite(member) || member <= 0) continue;
      if (reserved.has(member)) continue;
      const hasDraft = drafts.some(
        (d) => d.kind === "party" && d.owner_member === member,
      );
      if (hasDraft) continue;
      out.push({
        key: `job:${member}`,
        name: store.memberName(member),
        role: "party",
        text: job.text,
        state: job.state,
        reasoning: (job.reasoning ?? "").trim(),
        error: job.error,
      });
    }
    return out;
  }

  /**
   * Committed turns captured before a swipe. They render above the draft
   * carousel until the new variant lands (terminal handlers clear the
   * capture), and stay hidden while the same rows are still in the tail.
   */
  private originalBoxes(): ChatTurn[] {
    const visible = new Set((this.turns ?? []).map((turn) => turn.id));
    const order = new Map(this._groups.map((group, index) => [group.group_id, index]));
    return Object.entries(this._swipeOriginals ?? {})
      .sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
      .flatMap(([, turns]) => turns)
      .filter((turn) => !visible.has(turn.id));
  }

  private canSwipe(turn: ChatTurn): boolean {
    if (turn.role !== "assistant") return false;
    const meta = turn.meta;
    if (!meta) return true;
    if (meta.system || meta.source === "injected" || meta.owner_kind === "greeting") return false;
    return true;
  }

  private isGreeting(turn: ChatTurn): boolean {
    const meta = turn.meta;
    return meta?.owner_kind === "greeting" || meta?.source === "injected";
  }

  /** Cycles the committed greeting through the scenario's first messages. */
  private swipeGreeting(delta: number): void {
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

  private identifier(draft: DraftState): string {
    const parts = [draft.slot];
    const label = turnMetaLabel(draft.meta);
    if (label) parts.push(label);
    if (draft.anchor_turn_id) parts.push(`after #${draft.anchor_turn_id}`);
    if (draft.stale) parts.push("stale");
    return parts.join(" · ");
  }

  private draftRole(draft: DraftState): string {
    if (draft.kind === "greeting") return "greeting";
    return draft.owner_kind === "party" ? "party" : "assistant";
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

  /** Opens the detail inspector for a transient draft (prompt metadata). */
  private openDraftDetail(draft: DraftState): void {
    const chatId = store.activeChatId;
    if (!chatId) return;
    openWindowFor("turn-detail", chatId, null, { draft: draft.draft_key });
  }

  private emit(name: string, turn: ChatTurn): void {
    this.dispatchEvent(
      new CustomEvent<ChatTurn>(name, { detail: turn, bubbles: true, composed: true }),
    );
  }

  /** Starts editing the committed turn or draft hosted by the clicked action. */
  private beginEdit(event: Event): void {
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
    const drafts = this.draftBoxes();
    const pending = this.pendingBoxes();
    const originals = this.originalBoxes();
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
        ${tail.map((turn) => {
          const selected = this.selectionMode && (this.selectedIds ?? []).includes(turn.id);
          const isPrompt = turn.role === "user";
          const isGreeting = this.isGreeting(turn);
          return html`
            <turn-view
              .turn=${turn}
              .editable=${!this._streaming && !this.selectionMode}
              .selectionMode=${this.selectionMode}
              .selected=${selected}
              .actionsVisible=${true}
              .note=${isPrompt ? "awaiting reply" : ""}
              @select-turn=${(e: CustomEvent<ChatTurn>) => {
                e.stopPropagation();
                this.emit("select-turn", e.detail);
              }}
              @save-turn=${(e: CustomEvent<{ turn: ChatTurn; text: string }>) => {
                e.stopPropagation();
                this.dispatchEvent(new CustomEvent("edit-turn", {
                  detail: e.detail,
                  bubbles: true,
                  composed: true,
                }));
              }}
            >
              <div slot="actions" class="regen-row">
                ${this.selectionMode
                  ? html`<span class="selection-hint">${selected ? "selected" : "click to select"}</span>`
                  : html`
                      <button class="regen" title="Edit this ${isPrompt ? "prompt" : isGreeting ? "greeting" : "turn"}" @click=${this.beginEdit}>edit</button>
                      <button class="regen" title="Turn data (original / compressed / summary / payload)" @click=${() => this.emit("open-turn-detail", turn)}>details</button>
                      ${isGreeting
                        ? html`
                            <button
                              class="regen"
                              title="Previous greeting"
                              ?disabled=${this._streaming || this._greetings.length < 2}
                              @click=${() => this.swipeGreeting(-1)}
                            >‹</button>
                            <span class="greeting-index">
                              greeting ${Math.max(0, this._greetingIndex) + 1}/${this._greetings.length || 1}
                            </span>
                            <button
                              class="regen"
                              title="Next greeting"
                              ?disabled=${this._streaming || this._greetings.length < 2}
                              @click=${() => this.swipeGreeting(1)}
                            >›</button>
                          `
                        : isPrompt
                          ? html`<button
                              class="regen"
                              title="Generate a reply to this prompt"
                              ?disabled=${this._streaming}
                              @click=${() => this.emit("continue-turn", turn)}
                            >generate reply</button>`
                          : html`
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
                            `}
                      <button
                        class="regen"
                        title="Branch chat from this turn"
                        ?disabled=${this._streaming}
                        @click=${() => this.emit("branch-turn", turn)}
                      >branch</button>
                      <button
                        class="regen danger"
                        title="Delete turn"
                        ?disabled=${this._streaming}
                        @click=${() => this.emit("delete-turn", turn)}
                      >delete</button>
                    `}
              </div>
            </turn-view>
          `;
        })}
        ${originals.map(
          (turn) => html`
            <turn-view
              .turn=${turn}
              .editable=${false}
              .actionsVisible=${false}
              .note=${"original"}
            ></turn-view>
          `,
        )}
        ${drafts.map(
          (box) => html`
            <div class="turn draft ${this.draftRole(box.draft)} ${box.draft.stale ? "stale" : ""}">
              <div class="turn-head">
                <span class="turn-line">
                  <span class="owner">${box.name}</span><span> · </span><span class="time">${this.identifier(box.draft)}</span>
                  <span class="badge">${box.draft.dirty ? "transient" : "ready"}</span>
                </span>
                <div class="regen-row">
                  <button class="regen" title="Edit this draft" @click=${this.beginEdit}>edit</button>
                  <button
                    class="regen"
                    title="Draft data (text / prompt metadata)"
                    @click=${() => this.openDraftDetail(box.draft)}
                  >details</button>
                  ${box.canRegenerate
                    ? html`<button
                        class="regen"
                        ?disabled=${this._streaming}
                        title="regenerate this draft"
                        @click=${() => this.regenerate(box.draft)}
                      >regen</button>`
                    : null}
                </div>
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
        ${pending.map(
          (box) => html`
            <div class="turn pending ${box.role}">
              <div class="turn-head">
                <span class="turn-line">
                  <span class="owner">${box.name}</span><span> - </span><span class="time">${box.state}</span>
                  <span class="badge">${box.state === "ready" ? "ready" : "pending"}</span>
                </span>
              </div>
              ${box.error ? html`<div class="error">${box.error}</div>` : null}
              ${box.reasoning
                ? html`<details class="thinking" open>
                    <summary>thinking · ${box.reasoning.length} chars</summary>
                    <div class="thinking-text">${box.reasoning}</div>
                  </details>`
                : null}
              <div class="text turn-text">
                ${box.text.trim()
                  ? html`<rich-text .text=${box.text}></rich-text>`
                  : html`<div class="typing" aria-label="generating"><span></span><span></span><span></span></div>`}
              </div>
            </div>
          `,
        )}
      </div>
    `;
  }
}

customElements.define("last-reply", LastReply);
