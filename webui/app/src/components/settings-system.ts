import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import "./ui-help";
import { auth } from "../state/auth";
import { toast } from "../state/toast";
import type { SystemInfo } from "../api/types";
import { errorMessage } from "../api/errors";

// Admin-only core system settings. Changes are stored in the system DB
// and applied on the next server start.
export class SettingsSystem extends LitElement {
  static properties = {
    _info: { state: true },
    _mode: { state: true },
    _listen: { state: true },
    _port: { state: true },
    _error: { state: true },
    _saved: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 620px;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .error {
        color: var(--danger);
      }
      .ok {
        color: #6fbf73;
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
    `,
  ];

  declare _info: SystemInfo | null;
  declare _mode: "single" | "multi";
  declare _listen: string;
  declare _port: string;
  declare _error: string;
  declare _saved: string;

  constructor() {
    super();
    this._info = null;
    this._mode = "single";
    this._listen = "";
    this._port = "";
    this._error = "";
    this._saved = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    if (!auth.isAdmin) return;
    try {
      this._info = await api.system.get();
      this._mode = this._info.auth_mode;
      this._listen = this._info.listen;
      this._port = this._info.port;
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async save(): Promise<void> {
    this._error = "";
    this._saved = "";
    try {
      await api.system.put({
        auth_mode: this._mode,
        listen: this._listen.trim(),
        port: Number(this._port) || 0,
      });
      this._saved = "saved; restart the server to apply listen/port changes";
      toast("system settings saved", "success");
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  render() {
    if (!auth.isAdmin) return html`<div class="hint">admin required</div>`;
    return html`
      <label>auth mode <ui-help label="auth mode" text="single autologins the only account while it has no password; multi requires sessions and a password."></ui-help>
        <select .value=${this._mode} @change=${(e: Event) => (this._mode = (e.target as HTMLSelectElement).value as "single" | "multi")}>
          <option value="single">single-user autologin</option>
          <option value="multi">multiuser login</option>
        </select>
        <span class="hint">Switch to multiuser only after every account has a password.</span>
      </label>
      <label>listen host <ui-help label="listen host" text="Interface the server binds to. Use 0.0.0.0 or a LAN IP when other devices connect."></ui-help>
        <input .value=${this._listen} @input=${(e: Event) => (this._listen = (e.target as HTMLInputElement).value)} />
        <span class="hint">Use 127.0.0.1 for local-only or 0.0.0.0 for LAN. Secure remote access with a tunnel/VPN.</span>
      </label>
      <label>port <ui-help label="port" text="TCP port for the web UI and API. Changing it requires a server restart."></ui-help>
        <input type="number" min="1" max="65535" .value=${this._port} @input=${(e: Event) => (this._port = (e.target as HTMLInputElement).value)} />
      </label>
      <div class="row">
        <button @click=${this.save}>save system settings</button>
        <span class="hint">${this._info?.version ? `version ${this._info.version}` : ""}</span>
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._saved ? html`<div class="ok">${this._saved}</div>` : null}
    `;
  }
}

customElements.define("settings-system", SettingsSystem);
