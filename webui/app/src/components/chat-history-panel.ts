import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { store } from "../state/store";
import { publishChange, subscribeChange } from "../state/changes";
import { toast } from "../state/toast";
import { defaultHistoryConfig, normalizeHistoryConfig } from "../state/history";
import { SparseOverrides } from "../state/overrides";
import type { FieldAccess } from "../state/overrides";
import type { ChatInfo, HistoryConfig, HistorySettingsPatch } from "../api/types";

const HISTORY_KEYS = [
  "main_turns",
  "older_turns",
  "main_images",
  "older_images",
  "default_filter",
] as const;

type HistoryKey = (typeof HISTORY_KEYS)[number];

// History config is flat; the set path clamps/normalizes before storing.
const historyAccess: FieldAccess<HistoryConfig, HistoryKey> = {
  get: (config, key) => config[key],
  set: (config, key, value) => normalizeHistoryConfig({ ...config, [key]: value }),
};

// Chat-level history pull overrides layered over profile defaults.
export class ChatHistoryPanel extends LitElement {
  static properties = {
    chatId: { type: Number },
    _o: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 8px 10px;
        display: grid;
        gap: 8px;
      }
      legend {
        font-size: 11px;
        color: var(--muted);
        text-transform: uppercase;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 8px;
      }
      label.field {
        display: grid;
        gap: 3px;
        font-size: 12px;
      }
      .field-head {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .field-head .name {
        flex: 1;
      }
      .badge {
        font-size: 10px;
        color: var(--muted);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 5px;
      }
      .badge.over {
        color: var(--accent);
        border-color: var(--accent);
      }
      .reset {
        padding: 0 5px;
        font-size: 10px;
        line-height: 17px;
      }
      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 3px 5px;
      }
      .row {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
      .error {
        color: var(--danger);
        font-size: 12px;
      }
    `,
  ];

  declare chatId: number;
  declare _o: SparseOverrides<HistoryConfig, HistorySettingsPatch, HistoryKey>;
  declare _error: string;
  declare _busy: boolean;

  constructor() {
    super();
    this.chatId = 0;
    this._o = SparseOverrides.from(
      historyAccess,
      HISTORY_KEYS,
      { ...defaultHistoryConfig },
      { ...defaultHistoryConfig },
      {},
    );
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this._detachChanges = subscribeChange(
      "chat-settings",
      (change) => {
        const chatId = Number(change.detail?.chatId ?? 0);
        if (chatId && chatId !== this.chatId) return;
        if (this._o.dirty || this._busy) return;
        void this.load();
      },
      { remoteOnly: true },
    );
  }

  disconnectedCallback(): void {
    this._detachChanges?.();
    this._detachChanges = undefined;
    super.disconnectedCallback();
  }

  private _detachChanges?: () => void;

  private async load(): Promise<void> {
    if (!this.chatId) return;
    try {
      const info = await api.chats.get(this.chatId);
      this.applyInfo(info);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private applyInfo(info: ChatInfo): void {
    this._o = SparseOverrides.from(
      historyAccess,
      HISTORY_KEYS,
      info.history ?? { ...defaultHistoryConfig },
      info.history_inherited ?? info.history ?? { ...defaultHistoryConfig },
      info.history_overrides,
    );
  }

  private fieldValue(key: HistoryKey): unknown {
    return this._o.get(key);
  }

  private inheritedFieldValue(key: HistoryKey): unknown {
    return this._o.inheritedValue(key);
  }

  private setField(key: HistoryKey, value: unknown): void {
    this._o = this._o.withValue(key, value);
  }

  private reset(key: HistoryKey): void {
    this._o = this._o.withReset(key);
  }

  private overridden(key: HistoryKey): boolean {
    return this._o.isOverridden(key);
  }

  private field(label: string, key: HistoryKey, control: unknown) {
    const over = this.overridden(key);
    return html`
      <label class="field">
        <span class="field-head">
          <span class="name">${label}</span>
          <span class="badge ${over ? "over" : ""}">${over ? "override" : "inherited"}</span>
          ${over ? html`<button type="button" class="reset" @click=${() => this.reset(key)}>reset</button>` : null}
        </span>
        ${control}
        <span class="hint">Default: ${String(this.inheritedFieldValue(key))}</span>
      </label>
    `;
  }

  private async save(): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    this._error = "";
    try {
      const history = this._o.payload();
      if (!history) return;
      const info = await api.chats.updateSettings(this.chatId, { history });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId: this.chatId });
      this.applyInfo(info);
      await Promise.all([store.refreshTurns(), store.refreshImages()]);
      toast("history settings saved", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  private async resetAll(): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    this._error = "";
    try {
      const info = await api.chats.updateSettings(this.chatId, {
        history: this._o.resetAllPayload(),
      });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId: this.chatId });
      this.applyInfo(info);
      await Promise.all([store.refreshTurns(), store.refreshImages()]);
      toast("history overrides cleared", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  render() {
    const dirty = this._o.dirty;
    return html`
      <div class="row">
        <span class="hint">
          Chat overrides are layered over the profile pull settings in Settings → History.
        </span>
        <span class="row" style="margin-left:auto">
          <button type="button" ?disabled=${this._busy} @click=${this.resetAll}>reset all to profile defaults</button>
          <button type="button" ?disabled=${this._busy || !dirty} @click=${this.save}>save history overrides</button>
        </span>
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}

      <fieldset>
        <legend>Main chat pull</legend>
        <div class="grid">
          ${this.field(
            "newest turns",
            "main_turns",
            html`<input type="number" min="50" max="500" step="10" .value=${String(this.fieldValue("main_turns"))} @change=${(e: Event) => this.setField("main_turns", Number((e.target as HTMLInputElement).value))} />`,
          )}
          ${this.field(
            "newest images",
            "main_images",
            html`<input type="number" min="10" max="200" step="10" .value=${String(this.fieldValue("main_images"))} @change=${(e: Event) => this.setField("main_images", Number((e.target as HTMLInputElement).value))} />`,
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>History browser pull</legend>
        <div class="grid">
          ${this.field(
            "pull amount (turns)",
            "older_turns",
            html`<input type="number" min="25" max="500" step="10" .value=${String(this.fieldValue("older_turns"))} @change=${(e: Event) => this.setField("older_turns", Number((e.target as HTMLInputElement).value))} />`,
          )}
          ${this.field(
            "pull amount (images)",
            "older_images",
            html`<input type="number" min="10" max="200" step="10" .value=${String(this.fieldValue("older_images"))} @change=${(e: Event) => this.setField("older_images", Number((e.target as HTMLInputElement).value))} />`,
          )}
          ${this.field(
            "default filter",
            "default_filter",
            html`<select .value=${String(this.fieldValue("default_filter"))} @change=${(e: Event) => this.setField("default_filter", (e.target as HTMLSelectElement).value)}>
              <option value="all">all</option>
              <option value="user">user turns</option>
              <option value="assistant">assistant turns</option>
              <option value="party">party origin</option>
              <option value="universe">universe origin</option>
            </select>`,
          )}
        </div>
      </fieldset>
    `;
  }
}

customElements.define("chat-history-panel", ChatHistoryPanel);
