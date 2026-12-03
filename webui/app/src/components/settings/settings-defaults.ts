import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles, formStyles } from "../ui/styles";
import { loadProfile, saveUserConfig } from "../../state/profile";
import {
  connectionNeedForRole,
  connectionOptions,
  connections,
  connectionsFor,
  profileConnectionDefaults,
  profileDefaultsPatch,
} from "../../state/connections";
import type { ProfileConnectionDefaults, ProfileDefaultNeed } from "../../state/connections";
import type { Connection } from "../../api/types";
import { errorMessage } from "../../api/errors";
import type { PickerChangeDetail } from "../ui/ui-picker";
import "../ui/ui-help";
import "../ui/ui-picker";
import "../ui/ui-toggle";

// Profile connection choices: normal chat preselects new chats; the party,
// universe, and image roles are fallbacks. Leaves stay sparse; a zero role
// clears only its owner path.
const ROLE_LABELS: Record<ProfileDefaultNeed, string> = {
  chat: "normal chat",
  party: "party text",
  universe: "universe reaction",
  image: "image",
  image_text: "image text",
};

const ROLE_HELP: Record<ProfileDefaultNeed, string> = {
  chat:
    "Preselected connection for new chats and their main universe replies. Each chat can switch it later.",
  party:
    "Connection for party replies. One connection covers single and grouped calls; 0 uses the chat connection.",
  universe:
    "Optional override for universe reaction calls; 0 inherits the chat connection, which keeps the prompt cache warm.",
  image:
    "Image-capable connection for /image requests and regex image commands; 0 disables images.",
  image_text:
    "Connection that writes the image description; 0 uses the chat or universe connection.",
};

const ROLE_ZERO_LABELS: Record<ProfileDefaultNeed, string> = {
  chat: "no default (choose per chat)",
  party: "chat connection",
  universe: "inherit chat connection",
  image: "none (disabled)",
  image_text: "chat/universe connection",
};

function recordAt(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function imageTrustProxy(config: Record<string, unknown> | undefined): boolean {
  return Boolean(recordAt(config?.["image"])["trust_proxy"]);
}

// Defaults tab: the four profile connection defaults and the image result-URL
// proxy policy. Saving diffs against the values loaded on mount so unrelated
// leaves are never spread or clobbered.
export class SettingsDefaults extends LitElement {
  static properties = {
    _connections: { state: true },
    _defaults: { state: true },
    _initial: { state: true },
    _trustProxy: { state: true },
    _initialTrustProxy: { state: true },
    _status: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    formStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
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
        font-size: var(--font-hint);
        color: var(--muted);
        text-transform: uppercase;
      }
      .field {
        display: grid;
        gap: 3px;
        font-size: var(--font-label);
        min-width: 0;
      }
      .field-head {
        display: flex;
        gap: 6px;
        align-items: center;
        min-width: 0;
      }
      .field-head .name {
        flex: 1;
        min-width: 0;
      }
      .save-bar {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        position: sticky;
        bottom: 0;
        z-index: 2;
        padding: 8px 0;
        background: var(--bg);
        border-top: 1px solid var(--border);
        box-shadow: 0 -8px 12px -10px rgba(0, 0, 0, 0.8);
      }
      .ok {
        color: var(--success);
      }
    `,
  ];

  declare _connections: Connection[];
  declare _defaults: ProfileConnectionDefaults;
  declare _initial: ProfileConnectionDefaults;
  declare _trustProxy: boolean;
  declare _initialTrustProxy: boolean;
  declare _status: string;
  declare _error: string;
  declare _busy: boolean;

  constructor() {
    super();
    this._connections = [];
    this._defaults = { chat: 0, party: 0, universe: 0, image: 0, image_text: 0 };
    this._initial = { ...this._defaults };
    this._trustProxy = false;
    this._initialTrustProxy = false;
    this._status = "";
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [profile, conns] = await Promise.all([loadProfile(), connections.load()]);
      this._connections = conns;
      this._initial = profileConnectionDefaults(profile.config);
      this._defaults = { ...this._initial };
      this._initialTrustProxy = imageTrustProxy(profile.config);
      this._trustProxy = this._initialTrustProxy;
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private setNeed(need: ProfileDefaultNeed, id: number): void {
    const value = Number.isFinite(id) && id > 0 ? Math.trunc(id) : 0;
    this._defaults = { ...this._defaults, [need]: value };
    this._status = "";
    this._error = "";
  }

  private changed(): boolean {
    if (this._trustProxy !== this._initialTrustProxy) return true;
    return (Object.keys(this._initial) as ProfileDefaultNeed[]).some(
      (need) => this._defaults[need] !== this._initial[need],
    );
  }

  private async save(): Promise<void> {
    if (this._busy || !this.changed()) return;
    this._busy = true;
    this._status = "";
    this._error = "";
    const previousDefaults = { ...this._initial };
    const previousTrustProxy = this._initialTrustProxy;
    try {
      const { config, clear } = profileDefaultsPatch(this._defaults, this._initial);
      if (this._trustProxy !== this._initialTrustProxy) {
        config["image"] = {
          ...recordAt(config["image"]),
          trust_proxy: this._trustProxy,
        };
      }
      const saved = await saveUserConfig(config, clear);
      this._initial = profileConnectionDefaults(saved);
      this._defaults = { ...this._initial };
      this._initialTrustProxy = imageTrustProxy(saved);
      this._trustProxy = this._initialTrustProxy;
      this._status = "saved";
    } catch (err) {
      this._defaults = previousDefaults;
      this._trustProxy = previousTrustProxy;
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private pickerRow(need: ProfileDefaultNeed) {
    const list = connectionsFor(this._connections, connectionNeedForRole(need));
    const options = connectionOptions(list, {
      head: [{ key: "0", label: ROLE_ZERO_LABELS[need] }],
      meta: ["type", "model"],
    });
    return html`
      <label class="field">
        <span class="field-head">
          <span class="name">
            ${ROLE_LABELS[need]}
            <ui-help label=${ROLE_LABELS[need]} text=${ROLE_HELP[need]}></ui-help>
          </span>
        </span>
        <ui-picker
          data-default=${need}
          .items=${options}
          .value=${String(this._defaults[need])}
          searchable
          virtual
          search-placeholder="search connections…"
          empty-text="no connections"
          menu-height="260"
          @change=${(event: CustomEvent<PickerChangeDetail>) =>
            this.setNeed(need, Number(event.detail.key) || 0)}
        ></ui-picker>
      </label>
    `;
  }

  render() {
    return html`
      <fieldset>
        <legend>Connection defaults</legend>
        <div class="hint">
          Normal chat preselects the connection for new chats; the other roles are fallbacks used
          when a chat or scenario does not choose its own connection. Named connections live in
          Settings → Generation → Connections.
        </div>
        ${this.pickerRow("chat")} ${this.pickerRow("party")} ${this.pickerRow("universe")}
        ${this.pickerRow("image")} ${this.pickerRow("image_text")}
      </fieldset>

      <fieldset>
        <legend>Media network</legend>
        <ui-toggle
          label="trust HTTP proxy for provider result URLs"
          .checked=${this._trustProxy}
          @change=${(event: CustomEvent<boolean>) => {
            this._trustProxy = event.detail;
            this._status = "";
            this._error = "";
          }}
        ></ui-toggle>
        <div class="hint">
          Trusts the configured outbound HTTP proxy as the egress boundary for image result-URL
          fetches. It is not provider API auth and it does not loosen endpoint resolution.
        </div>
      </fieldset>

      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="save-bar">
        <button
          type="button"
          ?disabled=${this._busy || !this.changed()}
          @click=${this.save}
        >
          save defaults
        </button>
        ${this._status ? html`<span class="ok">${this._status}</span>` : null}
      </div>
    `;
  }
}

customElements.define("settings-defaults", SettingsDefaults);
