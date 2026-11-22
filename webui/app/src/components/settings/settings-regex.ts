import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { loadProfile, saveUserConfig } from "../../state/profile";
import type { RegexRule } from "../../api/types";
import { errorMessage } from "../../api/errors";
import { validateRegexRules } from "./regex-rules-editor";
import "./regex-rules-editor";

// Regex tab: user-scoped inbound/outbound find/replace rules.
export class SettingsRegex extends LitElement {
  static properties = {
    _rules: { state: true },
    _error: { state: true },
    _ok: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-2);
        max-width: 980px;
      }
      .error {
        color: var(--danger);
      }
      .ok {
        color: #6fbf73;
      }
      .row {
        display: flex;
        gap: var(--space-1);
      }
    `,
  ];

  declare _rules: RegexRule[];
  declare _error: string;
  declare _ok: string;

  constructor() {
    super();
    this._rules = [];
    this._error = "";
    this._ok = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const profile = await loadProfile();
      this._rules = Array.isArray(profile.config.regex) ? (profile.config.regex as RegexRule[]) : [];
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async save(): Promise<void> {
    this._error = "";
    this._ok = "";
    const invalid = validateRegexRules(this._rules);
    if (invalid) {
      this._error = invalid;
      return;
    }
    try {
      await saveUserConfig({ regex: this._rules });
      await this.load();
      this._ok = "saved";
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  render() {
    return html`
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._ok ? html`<div class="ok">${this._ok}</div>` : null}
      <regex-rules-editor
        .rules=${this._rules}
        @rules-change=${(e: CustomEvent<RegexRule[]>) => (this._rules = e.detail)}
      ></regex-rules-editor>
      <div class="row">
        <button @click=${this.save}>save rules</button>
      </div>
    `;
  }
}

customElements.define("settings-regex", SettingsRegex);
