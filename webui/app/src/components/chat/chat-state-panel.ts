import { LitElement, html, css } from "lit";
import { sharedStyles, formStyles } from "../ui/styles";
import { api } from "../../api/client";
import { toast } from "../../state/toast";
import { publishChange, subscribeChange } from "../../state/changes";
import "../ui/ui-toggle";
import "../ui/ui-help";
import "../ui/token-count";
import type { ChatState, StateEntry } from "../../api/types";
import { errorMessage } from "../../api/errors";

type Section = "static" | "volatile" | "transient";

// Chat state notes: named text entries injected into the prompt. This is
// the manual editor for the generic state substrate (scene trackers and
// other systems build on the same entries later).
export class ChatStatePanel extends LitElement {
  static properties = {
    chatId: { type: Number },
    _state: { state: true },
    _entries: { state: true },
    _enabled: { state: true },
    _busy: { state: true },
    _error: { state: true },
    _dirty: { state: true },
    _collapsed: { state: true },
  };

  static styles = [
    sharedStyles,
    formStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        min-width: 0;
      }
      .head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        min-width: 0;
      }
      .spacer {
        flex: 1;
        min-width: 0;
      }
      .legend {
        line-height: 1.4;
        overflow-wrap: anywhere;
      }
      .entry {
        display: grid;
        gap: 6px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
        background: var(--bg);
        min-width: 0;
      }
      .entry.collapsed {
        gap: 0;
        padding: 5px 8px;
      }
      .entry-head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        min-width: 0;
      }
      .entry-name {
        flex: 1 1 160px;
        min-width: 0;
      }
      .entry-index {
        color: var(--muted);
        font-size: var(--font-hint);
        font-variant-numeric: tabular-nums;
      }
      .entry-actions {
        display: flex;
        gap: 3px;
        align-items: center;
        flex: 0 0 auto;
      }
      .entry-actions button {
        padding: 0 5px;
        line-height: 18px;
      }
      .entry-note {
        font-size: var(--font-hint);
        color: var(--muted);
        min-width: 0;
      }
      .entry label {
        min-width: 0;
      }
      .entry textarea {
        min-height: 4.2em;
        resize: vertical;
        width: 100%;
      }
      .entry-note input {
        width: 100%;
      }
      .entry select {
        width: 100%;
      }
      .entry .grid {
        grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
        min-width: 0;
      }
      .entry .check {
        align-self: end;
      }
      .empty {
        color: var(--muted);
        font-size: var(--font-label);
      }
      @media (max-width: 640px) {
        .entry-head .entry-name {
          flex: 1 1 100%;
          order: 3;
        }
        .entry-head .entry-actions {
          order: 1;
          margin-left: auto;
        }
        .entry-head .entry-index {
          order: 2;
        }
      }
    `,
  ];

  declare chatId: number;
  declare _state: ChatState | null;
  declare _entries: StateEntry[];
  declare _enabled: boolean;
  declare _dbAction: boolean;
  declare _busy: boolean;
  declare _error: string;
  declare _dirty: boolean;
  declare _collapsed: Record<string, boolean>;

  constructor() {
    super();
    this.chatId = 0;
    this._state = null;
    this._entries = [];
    this._enabled = true;
    this._dbAction = false;
    this._busy = false;
    this._error = "";
    this._dirty = false;
    this._collapsed = {};
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.detachChanges = subscribeChange(
      "state",
      (change) => {
        const chatId = Number(change.detail?.chatId ?? 0);
        if (chatId && chatId !== this.chatId) return;
        // Remote saves win only when this panel has no unsaved edits.
        if (!this._dirty) void this.load();
      },
      { remoteOnly: true },
    );
  }

  disconnectedCallback(): void {
    this.detachChanges?.();
    this.detachChanges = undefined;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      // Do not lose the last keystrokes when the overlay closes mid-debounce.
      if (this._dirty) void this.save();
    }
    super.disconnectedCallback();
  }

  private detachChanges?: () => void;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every edit so an in-flight save cannot overwrite newer input. */
  private revision = 0;

  private async load(): Promise<void> {
    if (!this.chatId) return;
    this._error = "";
    try {
      const state = await api.chats.state(this.chatId);
      this._state = state;
      this._entries = state.entries.map((entry) => ({ ...entry }));
      this._enabled = state.enabled;
      this._dbAction = state.db_action === true;
      this._dirty = false;
    } catch (err) {
      this.fail(err);
    }
  }

  private fail(err: unknown): void {
    const message = errorMessage(err);
    this._error = message;
    toast(message, "error");
  }

  /** Notes autosave; callers mark dirty and schedule one debounced PUT. */
  private scheduleSave(): void {
    this._dirty = true;
    this.revision += 1;
    if (!this.chatId) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, 700);
  }

  private addEntry(): void {
    this._entries = [
      ...this._entries,
      {
        name: `note ${this._entries.length + 1}`,
        text: "",
        section: "volatile",
        order: this._entries.length * 10,
        enabled: true,
      },
    ];
    this.scheduleSave();
  }

  private updateEntry(index: number, patch: Partial<StateEntry>): void {
    this._entries = this._entries.map((entry, i) => (i === index ? { ...entry, ...patch } : entry));
    this.scheduleSave();
  }

  private removeEntry(index: number): void {
    this._entries = this._entries
      .filter((_, i) => i !== index)
      .map((entry, i) => ({ ...entry, order: i * 10 }));
    this.scheduleSave();
  }

  private moveEntry(index: number, delta: number): void {
    const next = [...this._entries];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    // Array order is the order field; reindex so the server renders it back
    // the same way (the editor no longer exposes a numeric order input).
    this._entries = next.map((entry, i) => ({ ...entry, order: i * 10 }));
    this.scheduleSave();
  }

  private entryKey(entry: StateEntry, index: number): string {
    return entry.name || `#${index}`;
  }

  private isCollapsed(entry: StateEntry, index: number): boolean {
    return this._collapsed[this.entryKey(entry, index)] === true;
  }

  private toggleCollapsed(entry: StateEntry, index: number): void {
    const key = this.entryKey(entry, index);
    this._collapsed = { ...this._collapsed, [key]: !this._collapsed[key] };
  }

  private async toggleEnabled(next: boolean): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    try {
      const info = await api.chats.updateSettings(this.chatId, { state: next });
      this._enabled = info.state_enabled ?? next;
      publishChange("state", { chatId: this.chatId });
      publishChange("chat-settings", { chatId: this.chatId });
      toast(next ? "state notes on" : "state notes off", "success");
    } catch (err) {
      this.fail(err);
    } finally {
      this._busy = false;
    }
  }

  private async toggleDBAction(next: boolean): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    try {
      const info = await api.chats.updateSettings(this.chatId, { actions: { db: next } });
      this._dbAction = info.actions?.db === true;
      publishChange("chat-settings", { chatId: this.chatId });
      toast(next ? "<db> command block on" : "<db> command block off", "success");
    } catch (err) {
      this.fail(err);
    } finally {
      this._busy = false;
    }
  }

  private async save(): Promise<void> {
    if (!this.chatId) return;
    const revision = this.revision;
    this._busy = true;
    this._error = "";
    try {
      const entries = this._entries.map((entry, index) => ({ ...entry, order: index * 10 }));
      const state = await api.chats.putState(this.chatId, entries);
      this._state = state;
      if (this.revision === revision) {
        this._entries = state.entries.map((entry) => ({ ...entry }));
        this._dirty = false;
      } else {
        // Typing continued while this request was in flight; keep the local
        // edits and schedule the follow-up save instead of clobbering them.
        this.scheduleSave();
      }
      publishChange("state", { chatId: this.chatId });
    } catch (err) {
      this.fail(err);
    } finally {
      this._busy = false;
    }
  }

  render() {
    return html`
      <div class="head">
        <ui-toggle
          .checked=${this._enabled}
          .disabled=${this._busy}
          label="state notes"
          @change=${(e: CustomEvent<boolean>) => void this.toggleEnabled(e.detail)}
        ></ui-toggle>
        <ui-toggle
          .checked=${this._dbAction}
          .disabled=${this._busy}
          label="<db> commands"
          @change=${(e: CustomEvent<boolean>) => void this.toggleDBAction(e.detail)}
        ></ui-toggle>
        <span class="spacer"></span>
        <span class="hint total">total <token-count
          .texts=${this._entries.map((entry) => entry.text)}
          label="all notes"
        ></token-count></span>
        <span class="hint">${this._busy ? "saving…" : this._dirty ? "unsaved changes" : ""}</span>
        <button @click=${this.addEntry}>+ note</button>
      </div>
      <div class="hint legend">
        Notes are prompt input. <strong>static</strong> joins the cached prefix;
        <strong>volatile</strong> renders near the reply every turn;
        <strong>transient</strong> re-rolls each turn. Keep volatile/transient notes brief.
        Changes save automatically. <strong>model-writable</strong> notes can be rewritten by
        the model's <code>&lt;state&gt;</code> reply block; other notes are read-only.
        The <strong>&lt;db&gt; commands</strong> switch adds an optional block for
        <code>/db</code>/<code>/lastreply</code> summary writes.
      </div>
      ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
      ${this._entries.length === 0
        ? html`<div class="empty">No state notes yet.</div>`
        : this._entries.map((entry, index) => this.renderEntry(entry, index))}
    `;
  }

  private renderEntry(entry: StateEntry, index: number) {
    const collapsed = this.isCollapsed(entry, index);
    return html`
      <div class="entry ${collapsed ? "collapsed" : ""}">
        <div class="entry-head">
          <ui-toggle
            .checked=${entry.enabled !== false}
            label="enabled"
            @change=${(e: CustomEvent<boolean>) => this.updateEntry(index, { enabled: e.detail })}
          ></ui-toggle>
          <input
            class="entry-name"
            .value=${entry.name}
            placeholder="name"
            @input=${(e: Event) => this.updateEntry(index, { name: (e.target as HTMLInputElement).value })}
          />
          <span class="entry-index" title="Display order">#${index + 1}</span>
          <div class="entry-actions">
            <button
              type="button"
              title=${collapsed ? "expand note" : "collapse note"}
              @click=${() => this.toggleCollapsed(entry, index)}
            >${collapsed ? "▸" : "▾"}</button>
            <button
              type="button"
              title="move up"
              ?disabled=${index === 0}
              @click=${() => this.moveEntry(index, -1)}
            >↑</button>
            <button
              type="button"
              title="move down"
              ?disabled=${index === this._entries.length - 1}
              @click=${() => this.moveEntry(index, 1)}
            >↓</button>
            <button type="button" title="remove note" @click=${() => this.removeEntry(index)}>×</button>
          </div>
        </div>
        ${collapsed
          ? null
          : html`
              <label class="entry-note">note (meta only) <ui-help
                label="note"
                text="Editor-only description. It is never sent to the model; use text for prompt content."
              ></ui-help>
                <input
                  .value=${entry.note ?? ""}
                  @input=${(e: Event) => this.updateEntry(index, { note: (e.target as HTMLInputElement).value })}
                />
              </label>
              <div class="grid">
                <label>placement <ui-help
                  label="placement"
                  text="static joins the cached prefix (cheap, rebuilt on edits); volatile renders near the reply every turn; transient re-rolls each turn (probability-style). Keep volatile and transient notes brief."
                ></ui-help>
                  <select
                    .value=${entry.section ?? "volatile"}
                    @change=${(e: Event) =>
                      this.updateEntry(index, { section: (e.target as HTMLSelectElement).value as Section })}
                  >
                    <option value="volatile">volatile — near the reply</option>
                    <option value="static">static — cached prefix</option>
                    <option value="transient">transient — re-rolled each turn</option>
                  </select>
                </label>
                <label class="check">
                  <input
                    type="checkbox"
                    .checked=${entry.writable === true}
                    @change=${(e: Event) =>
                      this.updateEntry(index, { writable: (e.target as HTMLInputElement).checked })}
                  />
                  model-writable <ui-help
                    label="model-writable"
                    text="When on, the model may rewrite this note from its <state> reply block. Only enabled writable notes are updated; unknown or over-long updates are ignored."
                  ></ui-help>
                </label>
              </div>
              <label>text <ui-help
                label="text"
                text="The note content injected into the prompt in the chosen placement."
              ></ui-help> <token-count .text=${entry.text} label="note"></token-count>
                <textarea
                  .value=${entry.text}
                  @input=${(e: Event) => this.updateEntry(index, { text: (e.target as HTMLTextAreaElement).value })}
                ></textarea>
              </label>
            `}
      </div>
    `;
  }
}

customElements.define("chat-state-panel", ChatStatePanel);
