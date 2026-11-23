import { html, css } from "lit";
import { sharedStyles, formStyles } from "../ui/styles";
import { ChatScopeElement } from "./chat-scope-element";
import { api, ApiError } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { toast } from "../../state/toast";
import { publishChange } from "../../state/changes";
import { confirmAction } from "../overlays/prompt-dialog";
import "../library/lorebook-entry-editor";
import "../ui/ui-help";
import type { FavoriteView, LorebookSpec } from "../../api/types";

// Starred lorebook entries: a compact per-chat shortlist for quick edits. The
// entry itself stays in its owning book; this panel only edits the reference's
// target and its spec.
export class ChatStarredPanel extends ChatScopeElement {
  static properties = {
    chatId: { type: Number },
    _favorites: { state: true },
    _drafts: { state: true },
    _collapsed: { state: true },
    _advanced: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    formStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-2);
        min-width: 0;
      }
      .head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .spacer { flex: 1; }
      .row {
        display: grid;
        gap: 4px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
        background: var(--bg);
        min-width: 0;
      }
      .row.warn {
        border-color: var(--warning, #d9a441);
        background: color-mix(in srgb, var(--warning, #d9a441) 8%, var(--bg));
      }
      .bar {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        min-width: 0;
      }
      .bar .name {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
        min-width: 0;
      }
      .bar .pos {
        display: flex;
        gap: 1px;
      }
      .bar button {
        padding: 0 5px;
        line-height: 18px;
      }
      .note {
        width: 100%;
        min-height: 3.4em;
        resize: vertical;
      }
      .preview {
        color: var(--muted);
        font-size: var(--font-label);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .after {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .after .spacer { flex: 1; }
      .warn-text {
        color: var(--warning, #d9a441);
        font-size: var(--font-hint);
      }
      .advanced {
        border-top: 1px solid var(--border);
        padding-top: var(--space-1);
      }
      .empty, .hint, .muted {
        color: var(--muted);
        font-size: var(--font-label);
      }
      .error { color: var(--danger); }
    `,
  ];

  declare _favorites: FavoriteView[];
  declare _drafts: Record<number, LorebookSpec>;
  declare _collapsed: Record<number, boolean>;
  declare _advanced: Record<number, boolean>;
  declare _error: string;
  declare _busy: boolean;

  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  private revisions = new Map<number, number>();

  constructor() {
    super();
    this._favorites = [];
    this._drafts = {};
    this._collapsed = {};
    this._advanced = {};
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.startChatScope(["chat-settings", "lorebook"]);
  }

  // The owner binds chatId after mount in both surfaces; load when it lands.
  willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("chatId") && this.chatId) this.scheduleScopeReload();
  }

  disconnectedCallback(): void {
    this.flushSaves();
    super.disconnectedCallback();
  }

  /** Writes every pending debounce now (window/overlay teardown). */
  private flushSaves(): void {
    for (const [id, timer] of this.timers) {
      clearTimeout(timer);
      const fav = this._favorites.find((item) => item.id === id);
      const spec = this._drafts[id];
      if (fav && spec) {
        void api.lorebooks
          .updateEntry(fav.scope, fav.book, fav.name, spec)
          .then(() => publishChange("lorebook", { chatId: this.chatId, entry: fav.name }))
          .catch(() => {});
      }
    }
    this.timers.clear();
  }

  protected async loadChat(): Promise<void> {
    if (!this.chatId) return;
    try {
      const res = await api.chats.favorites(this.chatId);
      this._favorites = res.favorites;
      this._drafts = {};
      this._error = "";
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  protected canReload(): boolean {
    return this.timers.size === 0 && !this._busy;
  }

  private specFor(fav: FavoriteView): LorebookSpec {
    return this._drafts[fav.id] ?? fav.spec ?? defaultNoteSpec();
  }

  private patch(fav: FavoriteView, patch: Partial<LorebookSpec>): void {
    const spec = { ...this.specFor(fav), ...patch };
    this._drafts = { ...this._drafts, [fav.id]: spec };
    this._favorites = this._favorites.map((item) =>
      item.id === fav.id ? { ...item, spec } : item,
    );
    this.scheduleSave(fav, spec);
  }

  private scheduleSave(fav: FavoriteView, spec: LorebookSpec): void {
    const revision = (this.revisions.get(fav.id) ?? 0) + 1;
    this.revisions.set(fav.id, revision);
    const existing = this.timers.get(fav.id);
    if (existing) clearTimeout(existing);
    this.timers.set(
      fav.id,
      setTimeout(() => {
        this.timers.delete(fav.id);
        if (this.revisions.get(fav.id) !== revision) return;
        void api.lorebooks
          .updateEntry(fav.scope, fav.book, fav.name, spec)
          .then(() => publishChange("lorebook", { chatId: this.chatId, entry: fav.name }))
          .catch((err) => {
            const message = errorMessage(err);
            this._error = message;
            toast(message, "error");
          });
      }, 600),
    );
  }

  private async create(): Promise<void> {
    if (!this.chatId || this._busy) return;
    this._busy = true;
    this._error = "";
    try {
      for (let n = 1; n <= 100; n++) {
        const name = `note ${n}`;
        if (this._favorites.some((fav) => fav.name === name)) continue;
        try {
          await api.lorebooks.createEntry("chat", String(this.chatId), name, defaultNoteSpec());
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) continue;
          throw err;
        }
        await api.chats.addFavorite(this.chatId, {
          scope: "chat",
          book: String(this.chatId),
          entry: name,
        });
        await this.loadChat();
        const created = this._favorites.find((fav) => fav.name === name);
        if (created) {
          this._advanced = { ...this._advanced, [created.id]: true };
        }
        toast("note created", "success");
        return;
      }
      toast("could not find a free note name", "error");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  private async unstar(fav: FavoriteView): Promise<void> {
    if (!this.chatId) return;
    try {
      await api.chats.removeFavorite(this.chatId, fav.id);
      this._favorites = this._favorites.filter((item) => item.id !== fav.id);
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async removeEntry(fav: FavoriteView): Promise<void> {
    if (!this.chatId || fav.scope !== "chat") return;
    if (
      !(await confirmAction(
        "Delete note",
        `Delete "${fav.name}" from the chat lorebook?`,
        true,
        "Delete",
      ))
    ) {
      return;
    }
    try {
      await api.lorebooks.removeEntry(fav.scope, fav.book, fav.name);
      await api.chats.removeFavorite(this.chatId, fav.id);
      await this.loadChat();
      toast("note deleted", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async move(index: number, delta: number): Promise<void> {
    if (!this.chatId) return;
    const next = [...this._favorites];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    this._favorites = next;
    try {
      await api.chats.reorderFavorites(this.chatId, next.map((fav) => fav.id));
    } catch (err) {
      this._error = errorMessage(err);
      await this.loadChat();
    }
  }

  private toggleCollapsed(id: number): void {
    this._collapsed = { ...this._collapsed, [id]: !this._collapsed[id] };
  }

  private toggleAdvanced(id: number): void {
    this._advanced = { ...this._advanced, [id]: !this._advanced[id] };
  }

  private renderRow(fav: FavoriteView, index: number) {
    const spec = this.specFor(fav);
    const collapsed = this._collapsed[fav.id] === true;
    const advanced = this._advanced[fav.id] === true;
    const warning = !fav.missing && !spec.transient;
    return html`
      <div class="row ${warning ? "warn" : ""}">
        <div class="bar">
          <input
            type="checkbox"
            title="enabled"
            .checked=${spec.enabled !== false}
            ?disabled=${fav.missing || this._busy}
            @change=${(e: Event) => this.patch(fav, { enabled: (e.target as HTMLInputElement).checked })}
          />
          <span class="name" title=${fav.name}>${fav.name}</span>
          ${fav.missing ? html`<span class="badge danger">missing</span>` : null}
          <span class="pos">
            <button title="move up" ?disabled=${index === 0} @click=${() => void this.move(index, -1)}>▲</button>
            <button title="move down" ?disabled=${index === this._favorites.length - 1} @click=${() => void this.move(index, 1)}>▼</button>
          </span>
          <button title="expand/collapse" @click=${() => this.toggleCollapsed(fav.id)}>
            ${collapsed ? "▸" : "▾"}
          </button>
        </div>
        ${collapsed
          ? html`<div class="preview" title=${spec.description}>${spec.description || "(empty)"}</div>`
          : html`
              ${warning
                ? html`<div class="warn-text">static: edits append an update every turn; transient reinserts the current text each turn</div>`
                : null}
              <textarea
                class="note"
                placeholder="note text"
                .value=${spec.description}
                ?disabled=${fav.missing || this._busy}
                @input=${(e: Event) => this.patch(fav, { description: (e.target as HTMLTextAreaElement).value })}
              ></textarea>
              <div class="after">
                <span class="muted">${fav.scope}${fav.book ? ` · ${fav.book}` : ""}</span>
                <span class="spacer"></span>
                <button @click=${() => this.toggleAdvanced(fav.id)}>
                  ${advanced ? "hide advanced" : "advanced"}
                </button>
                <button @click=${() => void this.unstar(fav)}>unstar</button>
                ${fav.scope === "chat"
                  ? html`<button class="danger" @click=${() => void this.removeEntry(fav)}>delete</button>`
                  : null}
              </div>
              ${advanced && !fav.missing
                ? html`<div class="advanced">
                    <lorebook-entry-editor
                      .spec=${spec}
                      hideHead
                      .triggersCollapsed=${true}
                      @spec-change=${(e: CustomEvent<LorebookSpec>) => this.patch(fav, e.detail)}
                    ></lorebook-entry-editor>
                  </div>`
                : null}
            `}
      </div>
    `;
  }

  render() {
    return html`
      <div class="head">
        <strong>Starred</strong>
        <span class="hint">${this._favorites.length} / 24</span>
        <span class="spacer"></span>
        <button ?disabled=${this._busy || !this.chatId} @click=${() => void this.create()}>
          + new note
        </button>
      </div>
      <div class="hint">
        Starred lore entries for quick edits. New notes default to transient, ignore budget,
        every turn, priority 10000. Static stars are tinted because edits append an update each turn.
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._favorites.length
        ? this._favorites.map((fav, index) => this.renderRow(fav, index))
        : html`<div class="empty">No starred entries. Star an entry in the chat lorebook.</div>`}
    `;
  }
}

function defaultNoteSpec(): LorebookSpec {
  return {
    description: "New note",
    enabled: true,
    transient: true,
    ignore_budget: true,
    on_turn_count: 1,
    priority: 10000,
  };
}

customElements.define("chat-starred-panel", ChatStarredPanel);

declare global {
  interface HTMLElementTagNameMap {
    "chat-starred-panel": ChatStarredPanel;
  }
}
