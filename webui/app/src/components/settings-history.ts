import { LitElement, html, css } from "lit";
import { sharedStyles, formStyles } from "./styles";
import { store } from "../state/store";
import "./ui-help";
import { loadHistoryConfig, saveHistoryConfig, normalizeHistoryConfig } from "../state/history";
import type { HistoryConfig } from "../api/types";

// History tab: per-profile pull windows and the browser's default filter.
export class SettingsHistory extends LitElement {
  static properties = {
    _cfg: { state: true },
    _error: { state: true },
    _saved: { state: true },
  };

  static styles = [
    sharedStyles,
    formStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 640px;
      }
      .error {
        color: var(--danger);
      }
      .ok {
        color: #6fbf73;
      }
    `,
  ];

  declare _cfg: HistoryConfig;
  declare _error: string;
  declare _saved: string;

  constructor() {
    super();
    this._cfg = { ...store.historyConfig };
    this._error = "";
    this._saved = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this._cfg = await loadHistoryConfig();
      store.setHistoryConfig(this._cfg);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private patch(patch: Partial<HistoryConfig>): void {
    this._cfg = normalizeHistoryConfig({ ...this._cfg, ...patch });
    this._saved = "";
  }

  private async save(): Promise<void> {
    this._error = "";
    this._saved = "";
    try {
      await saveHistoryConfig(this._cfg);
      store.setHistoryConfig(this._cfg);
      await store.refreshChatSettings();
      await Promise.all([store.refreshTurns(), store.refreshImages()]);
      this._saved = "saved";
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  render() {
    return html`
      <p class="hint">
        The main chat always pulls a fixed, unfiltered newest window. The history browser
        uses its own pull amount and filters; older history is never auto-loaded into the
        live conversation.
      </p>
      <fieldset>
        <legend>Main chat</legend>
        <div class="grid">
          <label>Newest turns <ui-help label="newest turns" text="Turns pulled into the live chat scroller (50-500). The newest window is always unfiltered."></ui-help>
            <input
              type="number"
              min="50"
              max="500"
              step="10"
              .value=${String(this._cfg.main_turns)}
              @change=${(e: Event) => this.patch({ main_turns: Number((e.target as HTMLInputElement).value) })}
            />
          </label>
          <label>Newest images <ui-help label="newest images" text="Image rows pulled into the live chat."></ui-help>
            <input
              type="number"
              min="10"
              max="200"
              step="10"
              .value=${String(this._cfg.main_images)}
              @change=${(e: Event) => this.patch({ main_images: Number((e.target as HTMLInputElement).value) })}
            />
          </label>
        </div>
      </fieldset>
      <fieldset>
        <legend>History browser</legend>
        <div class="grid">
          <label>Pull amount (turns) <ui-help label="history pull turns" text="Turns per page in the history browser. Older history never auto-loads into the live chat."></ui-help>
            <input
              type="number"
              min="25"
              max="500"
              step="10"
              .value=${String(this._cfg.older_turns)}
              @change=${(e: Event) => this.patch({ older_turns: Number((e.target as HTMLInputElement).value) })}
            />
          </label>
          <label>Pull amount (images) <ui-help label="history pull images" text="Image rows per page in the history browser."></ui-help>
            <input
              type="number"
              min="10"
              max="200"
              step="10"
              .value=${String(this._cfg.older_images)}
              @change=${(e: Event) => this.patch({ older_images: Number((e.target as HTMLInputElement).value) })}
            />
          </label>
          <label>Default filter <ui-help label="default history filter" text="Initial filter applied when the history browser opens."></ui-help>
            <select
              .value=${this._cfg.default_filter}
              @change=${(e: Event) =>
                this.patch({ default_filter: (e.target as HTMLSelectElement).value as HistoryConfig["default_filter"] })}
            >
              <option value="all">all</option>
              <option value="user">user turns</option>
              <option value="assistant">assistant turns</option>
              <option value="party">party origin</option>
              <option value="universe">universe origin</option>
            </select>
          </label>
        </div>
        <p class="hint">Main chat pulls unfiltered turns; filters apply only to this browser.</p>
      </fieldset>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._saved ? html`<div class="ok">${this._saved}</div>` : null}
      <div><button @click=${this.save}>save history settings</button></div>
    `;
  }
}

customElements.define("settings-history", SettingsHistory);
