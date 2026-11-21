import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { loadProfile, saveUserConfig } from "../state/profile";
import "./ui-help";
import type { RegexRule } from "../api/types";
import { errorMessage } from "../api/errors";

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
      .rule {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px;
        display: grid;
        gap: var(--space-1);
      }
      .grid {
        display: grid;
        grid-template-columns: 1.2fr 1.5fr 1.5fr 0.6fr 0.9fr 0.5fr;
        gap: var(--space-1);
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 2px 4px;
        min-width: 0;
      }
      .row {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        flex-wrap: wrap;
      }
      .error {
        color: var(--danger);
      }
      .ok {
        color: #6fbf73;
      }
      .muted {
        color: var(--muted);
      }
      button {
        font-size: var(--font-hint);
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

  private patchRule(index: number, patch: Partial<RegexRule>): void {
    this._rules = this._rules.map((r, i) => (i === index ? { ...r, ...patch } : r));
  }

  private move(index: number, delta: number): void {
    const next = index + delta;
    if (next < 0 || next >= this._rules.length) return;
    const copy = [...this._rules];
    [copy[index], copy[next]] = [copy[next], copy[index]];
    this._rules = copy;
  }

  private removeRule(index: number): void {
    this._rules = this._rules.filter((_, i) => i !== index);
  }

  private add(): void {
    this._rules = [
      ...this._rules,
      { name: "", find: "", replace: "", direction: "both", enabled: true },
    ];
  }

  private validate(): string {
    for (const [i, rule] of this._rules.entries()) {
      if (!rule.name?.trim()) return `rule ${i + 1}: name is required`;
      if (!rule.find?.trim()) return `rule ${i + 1}: find is required`;
      try {
        // U is a Go-only flag; JS just needs a compilable pattern.
        new RegExp(rule.find, (rule.flags ?? "").replace(/U/g, ""));
      } catch (err) {
        return `rule ${i + 1}: ${errorMessage(err)}`;
      }
    }
    return "";
  }

  private async save(): Promise<void> {
    this._error = "";
    this._ok = "";
    const invalid = this.validate();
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

  private ruleForm(rule: RegexRule, index: number) {
    return html`
      <div class="rule">
        <div class="grid">
          <label>name <ui-help label="rule name" text="Label for this rule in the list; not sent to the model."></ui-help><input .value=${rule.name} @change=${(e: Event) => this.patchRule(index, { name: (e.target as HTMLInputElement).value })} /></label>
          <label>find <ui-help label="find" text="Regular expression. {{user}} is expanded before matching."></ui-help><input .value=${rule.find} @change=${(e: Event) => this.patchRule(index, { find: (e.target as HTMLInputElement).value })} /></label>
          <label>replace <ui-help label="replace" text="Replacement text; capture groups use $1, $2, and so on."></ui-help><input .value=${rule.replace} @change=${(e: Event) => this.patchRule(index, { replace: (e.target as HTMLInputElement).value })} /></label>
          <label>flags <ui-help label="flags" text="Regex flags: i (ignore case), m (multiline), s (dotall), U (ungreedy)."></ui-help><input .value=${rule.flags ?? ""} placeholder="im" @change=${(e: Event) => this.patchRule(index, { flags: (e.target as HTMLInputElement).value })} /></label>
          <label>direction <ui-help label="direction" text="inbound transforms the prompt before it is sent; outbound transforms the visible reply."></ui-help>
            <select .value=${rule.direction ?? "both"} @change=${(e: Event) => this.patchRule(index, { direction: (e.target as HTMLSelectElement).value as RegexRule["direction"] })}>
              <option value="both">both</option>
              <option value="inbound">inbound</option>
              <option value="outbound">outbound</option>
            </select>
          </label>
          <label>enabled <ui-help label="enabled" text="Disabled rules stay listed but are skipped."></ui-help>
            <input type="checkbox" .checked=${rule.enabled !== false} @change=${(e: Event) => this.patchRule(index, { enabled: (e.target as HTMLInputElement).checked })} />
          </label>
        </div>
        <div class="row">
          <button @click=${() => this.move(index, -1)}>up</button>
          <button @click=${() => this.move(index, 1)}>down</button>
          <button @click=${() => this.removeRule(index)}>delete</button>
        </div>
      </div>
    `;
  }

  render() {
    return html`
      <div class="muted">
        Universe rules run first, then these user rules. Inbound transforms the prompt;
        outbound transforms visible model output before storage.
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._ok ? html`<div class="ok">${this._ok}</div>` : null}
      ${this._rules.map((r, i) => this.ruleForm(r, i))}
      <div class="row">
        <button @click=${this.add}>add rule</button>
        <button @click=${this.save}>save rules</button>
      </div>
    `;
  }
}

customElements.define("settings-regex", SettingsRegex);
