import { LitElement, html, css } from "lit";
import { sharedStyles, formStyles } from "./styles";
import { api } from "../api/client";
import { toast } from "../state/toast";
import { publishChange, subscribeChange } from "../state/changes";
import type { ChatState, StateEntry } from "../api/types";

type Section = "static" | "volatile" | "transient";

const SECTIONS: Section[] = ["volatile", "static", "transient"];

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
  };

  static styles = [
    sharedStyles,
    formStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
      }
      .head {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      .spacer {
        flex: 1;
      }
      .entry {
        display: grid;
        gap: 6px;
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
        background: var(--bg);
      }
      .entry-head {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .entry-head input {
        flex: 1;
        min-width: 0;
      }
      .entry textarea {
        min-height: 4.2em;
        resize: vertical;
      }
      .entry select,
      .entry input[type="number"] {
        width: 100%;
      }
      .empty {
        color: var(--muted);
        font-size: 12px;
      }
    `,
  ];

  declare chatId: number;
  declare _state: ChatState | null;
  declare _entries: StateEntry[];
  declare _enabled: boolean;
  declare _busy: boolean;
  declare _error: string;
  declare _dirty: boolean;

  constructor() {
    super();
    this.chatId = 0;
    this._state = null;
    this._entries = [];
    this._enabled = true;
    this._busy = false;
    this._error = "";
    this._dirty = false;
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
    super.disconnectedCallback();
  }

  private detachChanges?: () => void;

  private async load(): Promise<void> {
    if (!this.chatId) return;
    this._error = "";
    try {
      const state = await api.chats.state(this.chatId);
      this._state = state;
      this._entries = state.entries.map((entry) => ({ ...entry }));
      this._enabled = state.enabled;
      this._dirty = false;
    } catch (err) {
      this.fail(err);
    }
  }

  private fail(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this._error = message;
    toast(message, "error");
  }

  private addEntry(): void {
    this._entries = [
      ...this._entries,
      { name: `note ${this._entries.length + 1}`, text: "", section: "volatile", order: 0, enabled: true },
    ];
    this._dirty = true;
  }

  private updateEntry(index: number, patch: Partial<StateEntry>): void {
    this._entries = this._entries.map((entry, i) => (i === index ? { ...entry, ...patch } : entry));
    this._dirty = true;
  }

  private removeEntry(index: number): void {
    this._entries = this._entries.filter((_, i) => i !== index);
    this._dirty = true;
  }

  private moveEntry(index: number, delta: number): void {
    const next = [...this._entries];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    this._entries = next;
    this._dirty = true;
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

  private async save(): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    this._error = "";
    try {
      const state = await api.chats.putState(this.chatId, this._entries);
      this._state = state;
      this._entries = state.entries.map((entry) => ({ ...entry }));
      this._dirty = false;
      publishChange("state", { chatId: this.chatId });
      toast("state notes saved", "success");
    } catch (err) {
      this.fail(err);
    } finally {
      this._busy = false;
    }
  }

  render() {
    return html`
      <div class="head">
        <button
          class=${this._enabled ? "" : "muted"}
          ?disabled=${this._busy}
          @click=${() => this.toggleEnabled(!this._enabled)}
        >${this._enabled ? "state: on" : "state: off"}</button>
        <span class="spacer"></span>
        <button @click=${this.addEntry}>+ note</button>
        <button ?disabled=${this._busy || !this._dirty} @click=${this.save}>save notes</button>
      </div>
      <div class="hint">
        Notes are prompt input. Volatile notes render near the reply, static notes join the cached
        prefix, transient notes re-roll every turn.
      </div>
      ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
      ${this._entries.length === 0
        ? html`<div class="empty">No state notes yet.</div>`
        : this._entries.map((entry, index) => this.renderEntry(entry, index))}
    `;
  }

  private renderEntry(entry: StateEntry, index: number) {
    return html`
      <div class="entry">
        <div class="entry-head">
          <input
            .value=${entry.name}
            placeholder="name"
            @input=${(e: Event) => this.updateEntry(index, { name: (e.target as HTMLInputElement).value })}
          />
          <button @click=${() => this.moveEntry(index, -1)} ?disabled=${index === 0}>↑</button>
          <button @click=${() => this.moveEntry(index, 1)} ?disabled=${index === this._entries.length - 1}>↓</button>
          <button @click=${() => this.removeEntry(index)}>remove</button>
        </div>
        <div class="grid">
          <label>section
            <select
              .value=${entry.section ?? "volatile"}
              @change=${(e: Event) => this.updateEntry(index, { section: (e.target as HTMLSelectElement).value as Section })}
            >
              ${SECTIONS.map((section) => html`<option value=${section}>${section}</option>`)}
            </select>
          </label>
          <label>order
            <input
              type="number"
              .value=${String(entry.order ?? 0)}
              @change=${(e: Event) => this.updateEntry(index, { order: Number((e.target as HTMLInputElement).value) || 0 })}
            />
          </label>
        </div>
        <label>text
          <textarea
            .value=${entry.text}
            @input=${(e: Event) => this.updateEntry(index, { text: (e.target as HTMLTextAreaElement).value })}
          ></textarea>
        </label>
        <label class="hint">note (meta only)
          <input
            .value=${entry.note ?? ""}
            @input=${(e: Event) => this.updateEntry(index, { note: (e.target as HTMLInputElement).value })}
          />
        </label>
        <label class="hint">
          <input
            type="checkbox"
            .checked=${entry.enabled !== false}
            @change=${(e: Event) => this.updateEntry(index, { enabled: (e.target as HTMLInputElement).checked })}
          />
          enabled
        </label>
        <label class="hint">
          <input
            type="checkbox"
            .checked=${entry.writable === true}
            @change=${(e: Event) => this.updateEntry(index, { writable: (e.target as HTMLInputElement).checked })}
          />
          model-writable
        </label>
      </div>
    `;
  }
}

customElements.define("chat-state-panel", ChatStatePanel);
