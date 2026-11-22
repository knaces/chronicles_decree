import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { api } from "../../api/client";
import { store } from "../../state/store";
import { toast } from "../../state/toast";
import {
  debugConfig,
  loadDebugConfig,
  subscribeDebugConfig,
  updateDebugConfig,
  type DebugConfig,
} from "../../state/debug";
import type { PayloadPreview, SystemInfo } from "../../api/types";
import { captureJobs } from "../../state/capture";
import { logEntries } from "../../state/log";
import { buildDiagnosticBundle, diagnosticFilename } from "../../state/diagnostics";
import { downloadJson } from "../../state/download";
import "./payload-viewer";
import "../ui/ui-toggle";
import { errorMessage } from "../../api/errors";

// Debug tab: payload preview + connection/network health.
export class SettingsDebug extends LitElement {
  static properties = {
    standalone: { type: Boolean, reflect: true },
    _cfg: { state: true },
    _text: { state: true },
    _payload: { state: true },
    _busy: { state: true },
    _checking: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-3);
        max-width: 960px;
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
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      .check {
        display: flex;
        gap: 6px;
        align-items: center;
        font-size: var(--font-label);
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      textarea {
        min-height: 3em;
      }
      .hint {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
      }
      .health {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      .pill {
        display: inline-block;
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 0 7px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .pill.ok {
        color: #6fbf73;
        border-color: #3f6b45;
      }
      .pill.warn {
        color: #d6a84b;
        border-color: #7a642f;
      }
      .pill.bad {
        color: var(--danger);
        border-color: #6e3434;
      }
    `,
  ];

  declare standalone: boolean;
  declare _cfg: DebugConfig;
  declare _text: string;
  declare _payload: PayloadPreview | null;
  declare _busy: boolean;
  declare _checking: boolean;
  declare _error: string;
  private unsubscribe?: () => void;
  private unsubscribeConfig?: () => void;

  constructor() {
    super();
    this.standalone = false;
    this._cfg = debugConfig();
    this._text = "";
    this._payload = null;
    this._busy = false;
    this._checking = false;
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => this.requestUpdate());
    this.unsubscribeConfig = subscribeDebugConfig((cfg) => (this._cfg = cfg));
    void loadDebugConfig();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeConfig?.();
    super.disconnectedCallback();
  }

  private async toggle(key: keyof DebugConfig, value: boolean): Promise<void> {
    await updateDebugConfig({ [key]: value });
  }

  private async preview(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) {
      toast("no active chat", "error");
      return;
    }
    this._busy = true;
    this._error = "";
    try {
      this._payload = await api.chats.previewPayload(chatId, this._text);
      toast("payload built", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  private async clearPayloads(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) {
      toast("no active chat", "error");
      return;
    }
    try {
      const res = await api.chats.clearPayloads(chatId);
      toast(`cleared ${res.cleared} stored payload(s)`, "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }

  /** Downloads the support bundle (system, chat, context, jobs, logs). */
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

  private async checkNow(): Promise<void> {    const connectionId = Number(store.chatInfo?.connection_id ?? 0);
    if (!connectionId) {
      toast("chat has no connection configured", "error");
      return;
    }
    this._checking = true;
    store.setApiHealthState(true);
    try {
      const health = await api.connections.health(connectionId);
      store.setApiHealthState(false, health);
      toast(
        health.ok ? `api ok (${health.latency_ms} ms)` : health.reachable ? "api reachable with errors" : "api unreachable",
        health.ok ? "success" : "error",
      );
    } catch (err) {
      const message = errorMessage(err);
      store.setApiHealthState(false, null);
      toast(message, "error");
    } finally {
      this._checking = false;
    }
  }

  private healthPill() {
    const h = store.apiHealth;
    if (store.apiHealthChecking) return html`<span class="pill">checking…</span>`;
    if (!h) return html`<span class="pill">unknown</span>`;
    if (h.ok) return html`<span class="pill ok">ok · ${h.latency_ms} ms · ${h.models ?? 0} models</span>`;
    if (h.reachable) return html`<span class="pill warn">reachable · ${h.status ?? "error"}</span>`;
    return html`<span class="pill bad">unreachable</span>`;
  }

  private popOut(tab?: "terminal" | "capture" | "images"): void {
    this.dispatchEvent(
      new CustomEvent("open-debug-window", {
        detail: tab ? { tab } : undefined,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private openUiKit(): void {
    this.dispatchEvent(new CustomEvent("open-ui-kit", { bubbles: true, composed: true }));
  }

  render() {
    const info = store.chatInfo;
    const health = store.apiHealth;
    return html`
      ${this.standalone
        ? null
        : html`<div class="row">
            <button @click=${() => this.popOut()}>pop out debug</button>
            <button @click=${() => this.popOut("capture")}>pop out capture</button>
            <button @click=${() => this.popOut("images")}>pop out image lab</button>
            <button @click=${() => this.popOut("terminal")}>pop out terminal</button>
            <button @click=${this.openUiKit}>open UI kit</button>
            <span class="hint">Open this screen in its own window (Overview + Capture + Terminal tabs) to watch it next to the chat.</span>
          </div>`}
      <fieldset>
        <legend>Payload</legend>
        <ui-toggle
          label="Show full payload before submission"
          .checked=${this._cfg.showPayloadBeforeSend}
          @change=${(e: CustomEvent<boolean>) => this.toggle("showPayloadBeforeSend", e.detail)}
        ></ui-toggle>
        <span class="hint">
          Each send opens an approximate preview (scroll blocks, provider messages, final JSON body) built before the turn is committed. The committed request may differ slightly. Cancel returns the text to the prompt bar.
        </span>
        <ui-toggle
          label="Store exact request payload with generated turns"
          .checked=${this._cfg.storePayload}
          @change=${(e: CustomEvent<boolean>) => this.toggle("storePayload", e.detail)}
        ></ui-toggle>
        <span class="hint">
          Opt-in. Stores the provider body (not auth headers) on each turn/draft, up to 1 MiB,
          so the Turn details Payload tab can show the real bytes. Disable to stop new captures.
        </span>
        <div class="row">
          <button ?disabled=${!store.activeChatId} @click=${() => void this.clearPayloads()}>
            clear stored payloads (this chat)
          </button>
        </div>
        <label>draft text (optional preview)
          <textarea
            .value=${this._text}
            placeholder="Preview the next request with this user message…"
            @input=${(e: Event) => (this._text = (e.target as HTMLTextAreaElement).value)}
          ></textarea>
        </label>
        <div class="row">
          <button ?disabled=${this._busy || !store.activeChatId} @click=${this.preview}>
            ${this._busy ? "building…" : "preview payload"}
          </button>
          <span class="hint">Approximate preview: no turn is saved and no request is sent.</span>
        </div>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        ${this._payload ? html`<payload-viewer .payload=${this._payload}></payload-viewer>` : null}
      </fieldset>

      <fieldset>
        <legend>Diagnostics</legend>
        <span class="hint">
          One JSON file with the system/build identity, the current chat's context payload, active
          jobs, recent capture entries, and the terminal tail. Auth headers and secrets are never
          included.
        </span>
        <div class="row">
          <button @click=${() => void this.downloadBundle()}>download bundle</button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Connection checks</legend>
        <ui-toggle
          label="Continuous connection checks"
          .checked=${this._cfg.connectionChecks}
          @change=${(e: CustomEvent<boolean>) => this.toggle("connectionChecks", e.detail)}
        ></ui-toggle>
        <span class="hint">
          Keeps the chat session alive (~60s) and checks the app (~30s) and provider (~5min) so network problems show up in the status bar.
        </span>
        <div class="health">
          <div>server: <span class="pill ${store.serverHealth === "ok" ? "ok" : store.serverHealth === "down" ? "bad" : ""}">${store.serverHealth}</span></div>
          <div>network: <span class="pill ${store.networkOnline ? "ok" : "bad"}">${store.networkOnline ? "online" : "offline"}</span></div>
          <div>api: ${this.healthPill()}</div>
          ${health?.error ? html`<div class="error">${health.error}</div>` : null}
          <div class="hint">
            ${info?.connection_id ? `connection #${info.connection_id}` : "chat has no connection"}${store.lastKeepalive ? ` · last keepalive ${new Date(store.lastKeepalive * 1000).toLocaleTimeString()}` : ""}
          </div>
        </div>
        <div class="row">
          <button ?disabled=${this._checking || !info?.connection_id} @click=${this.checkNow}>
            ${this._checking ? "checking…" : "check connection now"}
          </button>
        </div>
      </fieldset>
    `;
  }
}

customElements.define("settings-debug", SettingsDebug);
