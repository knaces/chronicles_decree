import { LitElement, css, html } from "lit";
import type { RegexRule } from "../api/types";
import { errorMessage } from "../api/errors";
import { sharedStyles } from "./styles";
import "./ui-help";
import "./ui-multiselect";

/** Regex flags offered by the multiselect; unknown saved flags still render. */
const FLAG_OPTIONS = [
  { value: "i", label: "i", meta: "ignore case" },
  { value: "m", label: "m", meta: "multiline" },
  { value: "s", label: "s", meta: "dotall" },
  { value: "U", label: "U", meta: "ungreedy" },
];

/** Shared validation for profile and universe regex rules. */
export function validateRegexRules(rules: RegexRule[]): string {
  for (const [i, rule] of rules.entries()) {
    if (!rule.name?.trim()) return `rule ${i + 1}: name is required`;
    if (!rule.find?.trim()) return `rule ${i + 1}: find is required`;
    if (rule.older_than !== undefined && rule.older_than < 0) {
      return `rule ${i + 1}: older_than must be 0 or greater`;
    }
    if ((rule.older_than ?? 0) > 0 && rule.scope !== "history") {
      return `rule ${i + 1}: older_than requires scope history`;
    }
    if (rule.scope && !["all", "history", "prompt"].includes(rule.scope)) {
      return `rule ${i + 1}: scope must be all, history, or prompt`;
    }
    try {
      // U is a Go-only flag; JS just needs a compilable pattern.
      new RegExp(rule.find, (rule.flags ?? "").replace(/U/g, ""));
    } catch (err) {
      return `rule ${i + 1}: ${errorMessage(err)}`;
    }
  }
  return "";
}

/**
 * Ordered regex rule editor shared by Settings → Regex (profile rules) and
 * the universe editor (card rules). The host owns persistence; this element
 * emits `rules-change` on every edit.
 */
export class RegexRulesEditor extends LitElement {
  static properties = {
    rules: { attribute: false },
    _rules: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-2);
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
        grid-template-columns: 1.1fr 1.6fr 1.4fr 1fr;
        gap: var(--space-1);
      }
      .grid.second {
        grid-template-columns: 0.9fr 0.9fr 0.7fr auto;
      }
      .command {
        grid-column: 1 / -1;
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
      .muted {
        color: var(--muted);
        font-size: var(--font-label);
      }
      button {
        font-size: var(--font-hint);
      }
    `,
  ];

  declare rules: RegexRule[];
  declare _rules: RegexRule[];

  constructor() {
    super();
    this.rules = [];
    this._rules = [];
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.sync();
  }

  willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("rules")) this.sync();
  }

  private sync(): void {
    const incoming = this.rules ?? [];
    if (JSON.stringify(incoming) !== JSON.stringify(this._rules)) {
      this._rules = incoming.map((r) => ({ ...r }));
    }
  }

  private changed(next: RegexRule[]): void {
    this._rules = next;
    this.dispatchEvent(
      new CustomEvent<RegexRule[]>("rules-change", {
        detail: next,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private patch(index: number, patch: Partial<RegexRule>): void {
    this.changed(
      this._rules.map((rule, i) => {
        if (i !== index) return rule;
        const next = { ...rule, ...patch };
        // older_than only applies to history turns. Keep the rule valid:
        // setting a window moves the rule to history, and leaving history
        // clears the window.
        if ("older_than" in patch && (next.older_than ?? 0) > 0) next.scope = "history";
        if ("scope" in patch && next.scope !== "history") next.older_than = 0;
        return next;
      }),
    );
  }

  private move(index: number, delta: number): void {
    const next = index + delta;
    if (next < 0 || next >= this._rules.length) return;
    const copy = [...this._rules];
    [copy[index], copy[next]] = [copy[next], copy[index]];
    this.changed(copy);
  }

  private removeRule(index: number): void {
    this.changed(this._rules.filter((_, i) => i !== index));
  }

  /** Duplicate one rule directly after itself with a unique name. */
  private copyRule(index: number): void {
    const source = this._rules[index];
    if (!source) return;
    const names = new Set(this._rules.map((rule) => rule.name));
    let name = `${source.name || "rule"} COPY`;
    for (let n = 2; names.has(name); n++) name = `${source.name || "rule"} COPY ${n}`;
    const copy = [...this._rules];
    copy.splice(index + 1, 0, { ...source, name });
    this.changed(copy);
  }

  private add(): void {
    this.changed([
      ...this._rules,
      {
        name: "",
        find: "",
        replace: "",
        command: "",
        direction: "both",
        scope: "all",
        enabled: true,
      },
    ]);
  }

  private ruleForm(rule: RegexRule, index: number) {
    return html`
      <div class="rule">
        <div class="grid">
          <label>name <ui-help label="rule name" text="Label for this rule in the list; not sent to the model."></ui-help><input .value=${rule.name} @change=${(e: Event) => this.patch(index, { name: (e.target as HTMLInputElement).value })} /></label>
          <label>find <ui-help label="find" text="Regular expression. {{user}} and {{self}} are expanded before matching."></ui-help><input .value=${rule.find} @change=${(e: Event) => this.patch(index, { find: (e.target as HTMLInputElement).value })} /></label>
          <label>replace <ui-help label="replace" text="Replacement text; capture groups use $1, $2, and so on. Leave blank to strip the match."></ui-help><input .value=${rule.replace} @change=${(e: Event) => this.patch(index, { replace: (e.target as HTMLInputElement).value })} /></label>
          <label>flags <ui-help label="flags" text="Regex flags: i (ignore case), m (multiline), s (dotall), U (ungreedy)."></ui-help>
            <ui-multiselect
              .values=${Array.from(rule.flags ?? "")}
              .options=${FLAG_OPTIONS}
              .allowCreate=${false}
              placeholder="flags"
              @change=${(e: CustomEvent<string[]>) => this.patch(index, { flags: e.detail.join("") })}
            ></ui-multiselect>
          </label>
        </div>
        <label class="command">command <ui-help label="command" text="Optional prompt command run once per match. $1..$n expand from the capture groups and a leading slash is optional. Outbound rules run it on the model reply (for example image raw $1); inbound rules run it once on the new user prompt."></ui-help><input .value=${rule.command ?? ""} placeholder="image raw $1" @change=${(e: Event) => this.patch(index, { command: (e.target as HTMLInputElement).value })} /></label>
        <div class="grid second">
          <label>direction <ui-help label="direction" text="inbound transforms the prompt before it is sent; outbound transforms the visible reply. Commands run on the reply (outbound) or once at send time (inbound)."></ui-help>
            <select .value=${rule.direction ?? "both"} @change=${(e: Event) => this.patch(index, { direction: (e.target as HTMLSelectElement).value as RegexRule["direction"] })}>
              <option value="both">both</option>
              <option value="inbound">inbound</option>
              <option value="outbound">outbound</option>
            </select>
          </label>
          <label>scope <ui-help label="scope" text="all = every prompt block and outbound reply; prompt = instructions/lore/scenario only; history = chat turns only (including greetings)."></ui-help>
            <select .value=${rule.scope ?? "all"} @change=${(e: Event) => this.patch(index, { scope: (e.target as HTMLSelectElement).value as RegexRule["scope"] })}>
              <option value="all">all</option>
              <option value="prompt">prompt</option>
              <option value="history">history</option>
            </select>
          </label>
          <label>older than <ui-help label="older than" text="Skip the newest N history turns; setting a window switches scope to history. 0 applies to all history."></ui-help><input type="number" min="0" .value=${String(rule.older_than ?? 0)} @change=${(e: Event) => this.patch(index, { older_than: Number((e.target as HTMLInputElement).value) || 0 })} /></label>
          <label>enabled <ui-help label="enabled" text="Disabled rules stay listed but are skipped."></ui-help>
            <input type="checkbox" .checked=${rule.enabled !== false} @change=${(e: Event) => this.patch(index, { enabled: (e.target as HTMLInputElement).checked })} />
          </label>
        </div>
        <div class="row">
          <button type="button" @click=${() => this.move(index, -1)}>up</button>
          <button type="button" @click=${() => this.move(index, 1)}>down</button>
          <button type="button" @click=${() => this.copyRule(index)}>copy</button>
          <button type="button" @click=${() => this.removeRule(index)}>delete</button>
        </div>
      </div>
    `;
  }

  render() {
    return html`
      <div class="muted">
        Rules run in order. Card rules run before profile rules. Inbound transforms the prompt;
        outbound transforms visible model output before storage. History scope only touches chat
        turns, so a scenario greeting can carry setup text that never reaches the model. A command
        turns a match into an action: the shipped image rule strips &lt;image&gt;…&lt;/image&gt; and queues
        <code>image raw $1</code>. Add the matching instruction to a promptbook entry or a card to
        invite the model to emit that block.
      </div>
      ${this._rules.map((rule, index) => this.ruleForm(rule, index))}
      <div class="row">
        <button type="button" @click=${this.add}>add rule</button>
      </div>
    `;
  }
}

customElements.define("regex-rules-editor", RegexRulesEditor);

declare global {
  interface HTMLElementTagNameMap {
    "regex-rules-editor": RegexRulesEditor;
  }
}
