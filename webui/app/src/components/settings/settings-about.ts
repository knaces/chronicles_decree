import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { api } from "../../api/client";
import { auth } from "../../state/auth";
import { loadProfile } from "../../state/profile";
import { store } from "../../state/store";
import { captureJobs } from "../../state/capture";
import { logEntries } from "../../state/log";
import { buildDiagnosticBundle, diagnosticFilename } from "../../state/diagnostics";
import { downloadJson } from "../../state/download";
import { toast } from "../../state/toast";
import type { SystemInfo } from "../../api/types";
import { errorMessage } from "../../api/errors";

// About: build/session identity plus the support-bundle download. Read-only.
export class SettingsAbout extends LitElement {
  static properties = {
    _system: { state: true },
    _version: { state: true },
    _error: { state: true },
    _loading: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-3);
        max-width: 720px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: 8px 10px;
        display: grid;
        gap: var(--space-2);
      }
      legend {
        padding: 0 4px;
        font-size: var(--font-hint);
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .rows {
        display: grid;
        gap: var(--space-1);
        font-size: var(--font-label);
      }
      .rows div {
        display: flex;
        gap: var(--space-2);
        align-items: baseline;
      }
      .rows .key {
        color: var(--muted);
        min-width: 150px;
      }
      .rows .value {
        font-family: var(--mono, monospace);
        overflow-wrap: anywhere;
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .hint {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
      }
    `,
  ];

  declare _system: SystemInfo | null;
  declare _version: string;
  declare _error: string;
  declare _loading: boolean;

  constructor() {
    super();
    this._system = null;
    this._version = "";
    this._error = "";
    this._loading = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    this._loading = true;
    this._error = "";
    try {
      this._system = await api.system.get();
      try {
        this._version = (await loadProfile()).name;
      } catch {
        this._version = "";
      }
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._loading = false;
    }
  }

  private async downloadBundle(): Promise<void> {
    let system: SystemInfo | null = null;
    try {
      system = await api.system.get();
    } catch {
      system = null;
    }
    const now = new Date();
    downloadJson(
      diagnosticFilename(now),
      buildDiagnosticBundle({
        system,
        chat: store.chatInfo,
        chatId: store.activeChatId,
        context: store.context,
        jobs: store.activeJobs,
        capture: captureJobs(),
        log: logEntries(),
        now,
      }),
    );
    toast("diagnostic bundle downloaded", "success");
  }

  render() {
    const info = this._system;
    const user = auth.user;
    return html`
      <fieldset>
        <legend>Build</legend>
        <div class="rows">
          <div><span class="key">version</span><span class="value">${info?.version || "dev"}</span></div>
          <div><span class="key">auth mode</span><span class="value">${info?.auth_mode || "—"}</span></div>
          <div>
            <span class="key">listening</span>
            <span class="value">${info ? `${info.listen || "?"}:${info.port || "?"}` : "—"}</span>
          </div>
          <div>
            <span class="key">signed in as</span>
            <span class="value">${user ? `${user.username} (${user.role})` : "—"}</span>
          </div>
          <div>
            <span class="key">profile name</span>
            <span class="value">${this._version || "—"}</span>
          </div>
        </div>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        <div class="row">
          <button ?disabled=${this._loading} @click=${() => void this.load()}>
            ${this._loading ? "loading…" : "refresh"}
          </button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Support</legend>
        <span class="hint">
          One JSON file with the build identity, the current chat's context payload, active jobs,
          recent capture entries, and the terminal tail. Auth headers and secrets are never included.
        </span>
        <div class="row">
          <button @click=${() => void this.downloadBundle()}>download diagnostic bundle</button>
          <span class="hint">The same bundle is available in Settings → Debug.</span>
        </div>
      </fieldset>
    `;
  }
}

customElements.define("settings-about", SettingsAbout);
