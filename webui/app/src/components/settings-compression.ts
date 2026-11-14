import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { loadCompressorConfig, saveCompressorConfig, saveUserConfig } from "../state/config";

// Compression tab: full clientside worker config.
export class SettingsCompression extends LitElement {
  static properties = {
    _enabled: { state: true },
    _rate: { state: true },
    _keep: { state: true },
    _minChars: { state: true },
    _model: { state: true },
    _grouping: { state: true },
    _loaded: { state: true },
    _status: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 8px;
        max-width: 640px;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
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
      .check {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .muted {
        color: var(--muted);
      }
    `,
  ];

  declare _enabled: boolean;
  declare _rate: number;
  declare _keep: number;
  declare _minChars: number;
  declare _model: string;
  declare _grouping: string;
  declare _loaded: boolean;
  declare _status: string;

  constructor() {
    super();
    this._enabled = false;
    this._rate = 0.65;
    this._keep = 8;
    this._minChars = 80;
    this._model = "";
    this._grouping = "full_round";
    this._loaded = false;
    this._status = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    const cfg = await loadCompressorConfig();
    this._enabled = cfg.enabled;
    this._rate = cfg.rate;
    this._keep = cfg.keepTurns;
    this._minChars = cfg.minChars;
    this._model = cfg.model;
    try {
      const user = await api.user.get();
      const scroll = (user.config as Record<string, unknown> | undefined)?.["scroll"];
      const mode = (scroll as Record<string, unknown> | undefined)?.["turn_grouping"];
      this._grouping = mode === "party_rows" ? "party_rows" : "full_round";
    } catch {
      this._grouping = "full_round";
    }
    this._loaded = true;
  }

  private async save(): Promise<void> {
    const cfg = {
      enabled: this._enabled,
      rate: this._rate,
      keepTurns: this._keep,
      minChars: this._minChars,
      model: this._model,
    };
    await saveCompressorConfig(cfg);
    store.setCompressorConfig(cfg);
    try {
      const user = await api.user.get();
      const existing = ((user.config as Record<string, unknown> | undefined)?.["scroll"] ??
        {}) as Record<string, unknown>;
      await saveUserConfig({
        scroll: { ...existing, turn_grouping: this._grouping },
      });
    } catch {
      // The profile may be incomplete; the compressor config still saved.
    }
    this.dispatchEvent(new CustomEvent("compressor-config", { detail: cfg, bubbles: true, composed: true }));
    this._status = "saved";
  }

  render() {
    return html`
      <label class="check">
        <input type="checkbox" ?disabled=${!this._loaded} .checked=${this._enabled} @change=${(e: Event) => (this._enabled = (e.target as HTMLInputElement).checked)} />
        enabled (browser LLMLingua-2 worker; load happens when enabled)
      </label>
      <label>Rate (fraction of tokens kept)
        <input type="number" min="0.4" max="0.9" step="0.05" ?disabled=${!this._loaded} .value=${String(this._rate)} @change=${(e: Event) => (this._rate = Number((e.target as HTMLInputElement).value))} />
      </label>
      <label>Keep newest N turns raw
        <input type="number" min="0" ?disabled=${!this._loaded} .value=${String(this._keep)} @change=${(e: Event) => (this._keep = Number((e.target as HTMLInputElement).value))} />
      </label>
      <label>Minimum characters per turn
        <input type="number" min="0" ?disabled=${!this._loaded} .value=${String(this._minChars)} @change=${(e: Event) => (this._minChars = Number((e.target as HTMLInputElement).value))} />
      </label>
      <label>Model id
        <input ?disabled=${!this._loaded} .value=${this._model} @change=${(e: Event) => (this._model = (e.target as HTMLInputElement).value)} />
      </label>
      <label>Scroll logical turn grouping
        <select ?disabled=${!this._loaded} .value=${this._grouping} @change=${(e: Event) => (this._grouping = (e.target as HTMLSelectElement).value)}>
          <option value="full_round">full round (user prompt + all replies)</option>
          <option value="party_rows">party rows (user/party rows together)</option>
        </select>
      </label>
      <div class="muted">
        Grouping controls how rows count toward the scroll window and rebuild cadence. Saving
        reallocates open chats on their next pull.
      </div>
      <div class="muted">status: ${store.compressorStatus}${store.compressorBacklog ? ` (${store.compressorBacklog} queued)` : ""}</div>
      ${this._status ? html`<div class="muted">${this._status}</div>` : null}
      <div><button ?disabled=${!this._loaded} @click=${this.save}>save compression</button></div>
    `;
  }
}

customElements.define("settings-compression", SettingsCompression);
