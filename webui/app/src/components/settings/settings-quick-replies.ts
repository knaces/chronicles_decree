// Profile quick reply editor (Settings -> Profile). List + inline form;
// writes hit the profile API immediately so the prompt bar stays in step.
import { LitElement, html, css } from "lit";
import { api } from "../../api/client";
import type { QuickReply } from "../../api/types";
import { formStyles, sharedStyles } from "../ui/styles";
import { toast } from "../../state/toast";
import { confirmAction } from "../overlays/prompt-dialog";
import "../ui/ui-help";
import {
  loadQuickReplies,
  publishQuickReplies,
  subscribeQuickReplies,
} from "../../state/quick-replies";
import { errorMessage } from "../../api/errors";

export class SettingsQuickReplies extends LitElement {
  static properties = {
    _replies: { state: true },
    _selected: { state: true },
    _name: { state: true },
    _text: { state: true },
    _shortcut: { state: true },
    _category: { state: true },
    _filter: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  declare _replies: QuickReply[];
  declare _selected: string | null;
  declare _name: string;
  declare _text: string;
  declare _shortcut: string;
  declare _category: string;
  declare _filter: string;
  declare _error: string;
  declare _busy: boolean;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this._replies = [];
    this._selected = null;
    this._name = "";
    this._text = "";
    this._shortcut = "";
    this._category = "";
    this._filter = "";
    this._error = "";
    this._busy = false;
  }

  static styles = [
    sharedStyles,
    formStyles,
    css`
      :host {
        display: block;
      }
      .head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        margin-bottom: 8px;
      }
      .head .spacer {
        flex: 1;
      }
      .head .search {
        width: min(260px, 45vw);
      }
      .list {
        display: grid;
        gap: var(--space-1);
        margin: 6px 0;
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 4px 6px;
        cursor: pointer;
      }
      .row.selected {
        border-color: var(--accent);
        background: rgba(124, 156, 255, 0.08);
      }
      .row-name {
        font-size: var(--font-label);
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .row-meta {
        flex: 1;
        min-width: 0;
        font-size: var(--font-hint);
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .row button {
        padding: 1px 6px;
        font-size: var(--font-hint);
      }
      .shortcut {
        font-family: var(--mono, monospace);
        font-size: var(--font-hint);
        color: var(--accent);
      }
      .form {
        display: grid;
        gap: 6px;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr);
        align-items: end;
      }
      .form label {
        font-size: var(--font-label);
      }
      .form .wide {
        grid-column: 1 / -1;
      }
      .form textarea {
        min-height: 4em;
      }
      .form .actions {
        grid-column: 1 / -1;
        display: flex;
        gap: 6px;
      }
      @media (max-width: 700px) {
        .form {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = subscribeQuickReplies((items) => {
      this._replies = items;
    });
    void this.reload();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private async reload(): Promise<void> {
    this._replies = [...(await loadQuickReplies(true))];
  }
  private async refresh(): Promise<void> {
    const res = await api.quickReplies.list();
    publishQuickReplies(res.quick_replies ?? []);
    this._replies = res.quick_replies ?? [];
  }

  private select(reply: QuickReply): void {
    this._selected = reply.name;
    this._name = reply.name;
    this._text = reply.text;
    this._shortcut = reply.shortcut ?? "";
    this._category = reply.category ?? "";
    this._error = "";
  }

  /** Normalizes the stored shortcut spelling (the server also prefixes `/`). */
  private normalizeShortcut(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) return "";
    return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  }

  private filtered(): QuickReply[] {
    const query = this._filter.trim().toLowerCase();
    if (!query) return this._replies;
    return this._replies.filter((reply) =>
      [reply.name, reply.shortcut ?? "", reply.category ?? "", reply.text].some((value) =>
        value.toLowerCase().includes(query),
      ),
    );
  }

  private clear(): void {
    this._selected = null;
    this._name = "";
    this._text = "";
    this._shortcut = "";
    this._category = "";
    this._error = "";
  }

  private async save(e: Event): Promise<void> {
    e.preventDefault();
    if (this._busy) return;
    const name = (this._selected ?? this._name).trim();
    if (!name) {
      this._error = "name is required";
      return;
    }
    if (!this._text.trim()) {
      this._error = "text is required";
      return;
    }
    const shortcut = this.normalizeShortcut(this._shortcut);
    if (shortcut && /\s/.test(shortcut)) {
      this._error = "shortcut cannot contain spaces";
      return;
    }
    if (shortcut.toLowerCase() === "/image") {
      this._error = "/image is reserved";
      return;
    }
    this._busy = true;
    this._error = "";
    try {
      await api.quickReplies.put(name, {
        text: this._text,
        shortcut,
        category: this._category,
      });
      await this.refresh();
      this._selected = name;
      this._name = name;
      toast(`saved quick reply ${name}`, "success");
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    } finally {
      this._busy = false;
    }
  }

  private async removeReply(reply: QuickReply): Promise<void> {
    const ok = await confirmAction(
      "Delete quick reply",
      `Delete "${reply.name}"? Composer text already inserted is untouched.`,
      true,
      "Delete",
    );
    if (!ok) return;
    try {
      await api.quickReplies.remove(reply.name);
      if (this._selected === reply.name) this.clear();
      await this.refresh();
      toast(`deleted ${reply.name}`, "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }

  private async move(reply: QuickReply, delta: number): Promise<void> {
    const names = this._replies.map((item) => item.name);
    const index = names.indexOf(reply.name);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= names.length) return;
    [names[index], names[target]] = [names[target], names[index]];
    try {
      const res = await api.quickReplies.reorder(names);
      publishQuickReplies(res.quick_replies ?? []);
      this._replies = res.quick_replies ?? [];
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }

  render() {
    const editing = this._selected !== null;
    const replies = this.filtered();
    return html`
      <div class="head">
        <div>
          <strong>Quick replies</strong>
          <span class="hint">${this._replies.length} saved · type a shortcut in the composer for autocomplete</span>
        </div>
        <span class="spacer"></span>
        <input
          class="search"
          placeholder="filter name / shortcut / text…"
          .value=${this._filter}
          @input=${(e: Event) => (this._filter = (e.target as HTMLInputElement).value)}
        />
        <button type="button" @click=${() => this.clear()}>+ new</button>
      </div>
      <div class="list">
        ${replies.length
          ? replies.map(
              (reply) => html`
                <div
                  class="row ${reply.name === this._selected ? "selected" : ""}"
                  @click=${() => this.select(reply)}
                >
                  <span class="row-name">${reply.name}</span>
                  ${reply.shortcut
                    ? html`<span class="shortcut">${reply.shortcut}</span>`
                    : null}
                  <span class="row-meta">
                    ${reply.category ? `[${reply.category}] ` : ""}${reply.text}
                  </span>
                  <button type="button" title="move up"
                    ?disabled=${this._replies.findIndex((item) => item.name === reply.name) <= 0}
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      void this.move(reply, -1);
                    }}>↑</button>
                  <button type="button" title="move down"
                    ?disabled=${this._replies.findIndex((item) => item.name === reply.name) >= this._replies.length - 1}
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      void this.move(reply, 1);
                    }}>↓</button>
                  <button type="button" title="delete"
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      void this.removeReply(reply);
                    }}>×</button>
                </div>
              `,
            )
          : html`<div class="hint">${this._replies.length ? "No matches." : "No quick replies yet — create one below."}</div>`}
      </div>
      <form class="form" @submit=${this.save}>
        <label>name <ui-help label="quick reply name" text="Unique name for this snippet in the composer menu."></ui-help>
          <input
            .value=${this._name}
            ?disabled=${editing}
            placeholder="greet"
            @input=${(e: Event) => (this._name = (e.target as HTMLInputElement).value)}
          />
        </label>
        <label>shortcut <ui-help label="shortcut" text="Optional /shortcut for autocomplete. It is lowercased, cannot contain spaces, and must be unique."></ui-help>
          <input
            .value=${this._shortcut}
            placeholder="/hi"
            @input=${(e: Event) => (this._shortcut = (e.target as HTMLInputElement).value)}
          />
        </label>
        <label>category <ui-help label="category" text="Optional filter label in the quick-reply list."></ui-help>
          <input
            .value=${this._category}
            placeholder="social (optional)"
            @input=${(e: Event) => (this._category = (e.target as HTMLInputElement).value)}
          />
        </label>
        <label class="wide">text <ui-help label="quick reply text" text="Inserted into the composer; macros and /image still resolve at send time."></ui-help>
          <textarea
            .value=${this._text}
            placeholder="Text inserted into the composer. {{user}}, {{allparty}}, {{allnotuser}} and /image work."
            @input=${(e: Event) => (this._text = (e.target as HTMLTextAreaElement).value)}
          ></textarea>
        </label>
        <div class="actions">
          <button type="submit" ?disabled=${this._busy}>
            ${editing ? "save" : "create"}
          </button>
          ${editing
            ? html`<button type="button" @click=${() => this.clear()}>new</button>`
            : null}
          <span class="hint">
            Shortcuts auto-prefix <code>/</code>, lower-case, and may not contain spaces.
            Macros expand at send time.
          </span>
        </div>
      </form>
      ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
    `;
  }
}

customElements.define("settings-quick-replies", SettingsQuickReplies);

declare global {
  interface HTMLElementTagNameMap {
    "settings-quick-replies": SettingsQuickReplies;
  }
}
