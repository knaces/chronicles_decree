import { LitElement, css, html } from "lit";
import type { RegexRule, RegexRuleSet, RegexTarget } from "../../api/types";
import { errorMessage } from "../../api/errors";
import { sharedStyles } from "../ui/styles";
import "../ui/ui-help";
import "../ui/ui-multiselect";

/** Regex flags offered by the multiselect; unknown saved flags still render. */
const FLAG_OPTIONS = [
  { value: "i", label: "i", meta: "ignore case" },
  { value: "m", label: "m", meta: "multiline" },
  { value: "s", label: "s", meta: "dotall" },
  { value: "U", label: "U", meta: "ungreedy" },
];

export const FROM_TARGETS: { value: RegexTarget; label: string; meta: string }[] = [
  { value: "to_user_response", label: "ToUserResponse", meta: "universe reply to the user" },
  { value: "to_party_response", label: "ToPartyResponse", meta: "universe reply to a party message" },
  { value: "to_party_generation", label: "ToPartyGeneration", meta: "party generated turn" },
];

export const TO_TARGETS: { value: RegexTarget; label: string; meta: string }[] = [
  { value: "user_message", label: "UserMessage", meta: "request to the universe for a user message" },
  { value: "party_message", label: "PartyMessage", meta: "request to the universe for a party message" },
  {
    value: "party_generation_request",
    label: "PartyGenerationRequest",
    meta: "request for a party LLM turn",
  },
];

const FROM_VALUES = new Set(FROM_TARGETS.map((option) => option.value));
const TO_VALUES = new Set(TO_TARGETS.map((option) => option.value));

export type RegexSide = "from_provider" | "to_provider";

/** Stable-ish id for a new rule (the server treats it as opaque). */
export function newRuleId(existing: string[] = []): string {
  const used = new Set(existing);
  for (;;) {
    const id = `rx_${Math.random().toString(36).slice(2, 10)}`;
    if (!used.has(id)) return id;
  }
}

/** Ensures every rule has an id (server-side per-chat overrides need one). */
export function withRuleIds(set: RegexRuleSet): RegexRuleSet {
  const all = [...(set.from_provider ?? []), ...(set.to_provider ?? [])];
  const ids = all.map((rule) => rule.id).filter((id): id is string => !!id);
  const assign = (rules: RegexRule[]) =>
    rules.map((rule) =>
      rule.id ? rule : { ...rule, id: newRuleId([...ids, rule.name ?? ""]) },
    );
  return {
    from_provider: assign(set.from_provider ?? []),
    to_provider: assign(set.to_provider ?? []),
  };
}

/** Maps a target to its analogous target on the other side. */
export function flipTarget(target: RegexTarget): RegexTarget {
  switch (target) {
    case "to_user_response":
      return "user_message";
    case "to_party_response":
      return "party_message";
    case "to_party_generation":
      return "party_generation_request";
    case "user_message":
      return "to_user_response";
    case "party_message":
      return "to_party_response";
    case "party_generation_request":
      return "to_party_generation";
  }
}

function ruleLabel(rule: RegexRule, index: number): string {
  return rule.name?.trim() || rule.id || `rule ${index + 1}`;
}

/** Shared validation for profile and universe rule sets. */
export function validateRegexRules(set: RegexRuleSet): string {
  const sides: { side: RegexSide; rules: RegexRule[]; allowed: Set<RegexTarget> }[] = [
    { side: "from_provider", rules: set.from_provider ?? [], allowed: FROM_VALUES },
    { side: "to_provider", rules: set.to_provider ?? [], allowed: TO_VALUES },
  ];
  for (const { side, rules, allowed } of sides) {
    for (const [i, rule] of rules.entries()) {
      const label = ruleLabel(rule, i);
      if (!rule.find?.trim()) return `${side} ${label}: find is required`;
      const targets = rule.targets ?? [];
      if (targets.length === 0) return `${side} ${label}: choose at least one target`;
      if (targets.some((target) => !allowed.has(target))) {
        return `${side} ${label}: target belongs to the other section`;
      }
      const older = rule.older_than ?? -1;
      if (older < -1) return `${side} ${label}: older_than must be -1 or greater`;
      if (side === "to_provider") {
        if (!rule.instruction && !rule.lore && !rule.scenario && !rule.history) {
          return `${side} ${label}: choose at least one block group`;
        }
        if (older !== -1 && !rule.history) {
          return `${side} ${label}: older_than requires the history group`;
        }
      } else {
        const begin = (rule.boundary_begin ?? "").trim();
        const end = (rule.boundary_end ?? "").trim();
        if (!!begin !== !!end) return `${side} ${label}: set both boundaries or neither`;
      }
      try {
        // U is a Go-only flag; JS just needs a compilable pattern.
        new RegExp(rule.find, (rule.flags ?? "").replace(/U/g, ""));
      } catch (err) {
        return `${side} ${label}: ${errorMessage(err)}`;
      }
    }
  }
  return "";
}

/**
 * Ordered regex rule editor shared by Settings → Regex (profile rules) and
 * the universe editor (card rules). The host owns persistence; this element
 * emits `rules-change` with the whole two-section set on every edit.
 */
export class RegexRulesEditor extends LitElement {
  static properties = {
    rules: { attribute: false },
    _rules: { state: true },
    _expanded: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-2);
      }
      .group {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
        display: grid;
        gap: var(--space-1);
      }
      .group-head {
        display: flex;
        align-items: baseline;
        gap: var(--space-2);
        flex-wrap: wrap;
      }
      .group-head strong {
        font-size: var(--font-label);
      }
      .group-head .spacer {
        flex: 1;
      }
      .rule {
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 4px 6px;
        display: grid;
        gap: var(--space-1);
      }
      .head {
        display: flex;
        align-items: center;
        gap: var(--space-1);
        flex-wrap: wrap;
        cursor: pointer;
      }
      .head code {
        color: var(--muted);
        font-size: var(--font-hint);
        flex: 0 0 auto;
      }
      .head .name {
        flex: 1 1 160px;
        min-width: 120px;
      }
      .head .note {
        flex: 2 1 220px;
        min-width: 140px;
      }
      .head .chev {
        width: 1.2em;
        color: var(--muted);
        text-align: center;
      }
      .badges {
        display: flex;
        gap: 4px;
        flex-wrap: wrap;
      }
      .badge {
        font-size: var(--font-hint);
        color: var(--muted);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 6px;
      }
      .badge.danger {
        color: var(--danger);
        border-color: var(--danger);
      }
      .fields {
        display: grid;
        gap: var(--space-1);
        padding-top: var(--space-1);
        border-top: 1px dashed var(--border);
      }
      .grid4 {
        display: grid;
        grid-template-columns: 1fr 1fr 1.4fr 0.8fr;
        gap: var(--space-1);
      }
      .grid2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: var(--space-1);
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-hint);
        color: var(--muted);
        min-width: 0;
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
      .checks {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        font-size: var(--font-hint);
      }
      .checks label {
        display: flex;
        gap: 4px;
        align-items: center;
        color: var(--fg);
      }
      .checks .older input {
        width: 5.5em;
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
      @media (max-width: 760px) {
        .grid4,
        .grid2 {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  declare rules: RegexRuleSet;
  declare _rules: RegexRuleSet;
  declare _expanded: Set<string>;

  constructor() {
    super();
    this.rules = {};
    this._rules = { from_provider: [], to_provider: [] };
    this._expanded = new Set();
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.sync();
  }

  willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("rules")) this.sync();
  }

  private sync(): void {
    const incoming = withRuleIds(this.rules ?? {});
    if (JSON.stringify(incoming) === JSON.stringify(this._rules)) return;
    this._rules = incoming;
  }

  private emit(next: RegexRuleSet): void {
    this._rules = next;
    this.dispatchEvent(
      new CustomEvent<RegexRuleSet>("rules-change", {
        detail: next,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private rulesOf(side: RegexSide): RegexRule[] {
    return (side === "from_provider" ? this._rules.from_provider : this._rules.to_provider) ?? [];
  }

  private setRules(side: RegexSide, rules: RegexRule[]): void {
    this.emit(
      side === "from_provider"
        ? { ...this._rules, from_provider: rules }
        : { ...this._rules, to_provider: rules },
    );
  }

  private patch(side: RegexSide, index: number, patch: Partial<RegexRule>): void {
    const rules = this.rulesOf(side).map((rule, i) => {
      if (i !== index) return rule;
      const next = { ...rule, ...patch };
      if (side === "to_provider" && patch.history === false && (next.older_than ?? -1) !== -1) {
        next.older_than = -1;
      }
      return next;
    });
    this.setRules(side, rules);
  }

  private move(side: RegexSide, index: number, delta: number): void {
    const next = index + delta;
    const rules = this.rulesOf(side);
    if (next < 0 || next >= rules.length) return;
    const copy = [...rules];
    [copy[index], copy[next]] = [copy[next], copy[index]];
    this.setRules(side, copy);
  }

  private removeRule(side: RegexSide, index: number): void {
    this.setRules(side, this.rulesOf(side).filter((_, i) => i !== index));
  }

  private copyRule(side: RegexSide, index: number): void {
    const source = this.rulesOf(side)[index];
    if (!source) return;
    const names = new Set(this.rulesOf(side).map((rule) => rule.name));
    let name = `${source.name || "rule"} COPY`;
    for (let n = 2; names.has(name); n++) name = `${source.name || "rule"} COPY ${n}`;
    const copy: RegexRule = {
      ...source,
      id: newRuleId(this.allIds()),
      name,
      targets: [...(source.targets ?? [])],
    };
    const rules = [...this.rulesOf(side)];
    rules.splice(index + 1, 0, copy);
    this.setRules(side, rules);
    this.expand(copy.id!);
  }

  private copyToOther(side: RegexSide, index: number): void {
    const source = this.rulesOf(side)[index];
    if (!source) return;
    const other: RegexSide = side === "from_provider" ? "to_provider" : "from_provider";
    const suffix = other === "from_provider" ? "(from provider)" : "(to provider)";
    const copy: RegexRule = {
      ...source,
      id: newRuleId(this.allIds()),
      name: `${source.name || "rule"} ${suffix}`,
      targets: (source.targets ?? []).map(flipTarget),
    };
    // Fields the other side cannot use.
    if (other === "to_provider") {
      delete copy.boundary_begin;
      delete copy.boundary_end;
      copy.instruction = true;
      copy.lore = false;
      copy.scenario = false;
      copy.history = false;
      copy.older_than = -1;
    } else {
      delete copy.instruction;
      delete copy.lore;
      delete copy.scenario;
      delete copy.history;
      delete copy.older_than;
    }
    this.setRules(other, [...this.rulesOf(other), copy]);
    this.expand(copy.id!);
  }

  private add(side: RegexSide): void {
    const firstTarget = side === "from_provider" ? "to_user_response" : "user_message";
    const rule: RegexRule = {
      id: newRuleId(this.allIds()),
      name: "",
      note: "",
      targets: [firstTarget],
      find: "",
      replace: "",
      command: "",
      flags: "",
      capture_once: false,
      ...(side === "from_provider"
        ? { boundary_begin: "", boundary_end: "" }
        : { instruction: true, lore: false, scenario: false, history: false, older_than: -1 }),
      enabled: true,
    };
    this.setRules(side, [...this.rulesOf(side), rule]);
    this.expand(rule.id!);
  }

  private allIds(): string[] {
    return [...this.rulesOf("from_provider"), ...this.rulesOf("to_provider")]
      .map((rule) => rule.id)
      .filter((id): id is string => !!id);
  }

  private expand(id: string): void {
    const next = new Set(this._expanded);
    next.add(id);
    this._expanded = next;
  }

  private toggle(id: string): void {
    const next = new Set(this._expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this._expanded = next;
  }

  private collapseAll(side: RegexSide): void {
    const next = new Set(this._expanded);
    for (const rule of this.rulesOf(side)) if (rule.id) next.delete(rule.id);
    this._expanded = next;
  }

  private expandAll(side: RegexSide): void {
    const next = new Set(this._expanded);
    for (const rule of this.rulesOf(side)) if (rule.id) next.add(rule.id);
    this._expanded = next;
  }

  private targetOptions(side: RegexSide) {
    return side === "from_provider" ? FROM_TARGETS : TO_TARGETS;
  }

  private head(side: RegexSide, rule: RegexRule, index: number) {
    const expanded = !rule.id || this._expanded.has(rule.id);
    const flags = [
      rule.instruction && "instruction",
      rule.lore && "lore",
      rule.scenario && "scenario",
      rule.history && "history",
    ].filter(Boolean) as string[];
    return html`
      <div class="head" @click=${() => rule.id && this.toggle(rule.id)}>
        <span class="chev">${expanded ? "▾" : "▸"}</span>
        <input
          type="checkbox"
          title="enabled"
          .checked=${rule.enabled !== false}
          @click=${(e: Event) => e.stopPropagation()}
          @change=${(e: Event) =>
            this.patch(side, index, { enabled: (e.target as HTMLInputElement).checked })}
        />
        <code>${rule.id ?? ""}</code>
        <input
          class="name"
          placeholder="rule name"
          .value=${rule.name ?? ""}
          @click=${(e: Event) => e.stopPropagation()}
          @change=${(e: Event) =>
            this.patch(side, index, { name: (e.target as HTMLInputElement).value })}
        />
        <input
          class="note"
          placeholder="note (metadata only)"
          .value=${rule.note ?? ""}
          @click=${(e: Event) => e.stopPropagation()}
          @change=${(e: Event) =>
            this.patch(side, index, { note: (e.target as HTMLInputElement).value })}
        />
        <span class="badges">
          <span class="badge">${rule.targets?.length ?? 0} target(s)</span>
          ${side === "from_provider"
            ? html`<span class="badge danger">destructive</span>`
            : flags.length
              ? html`<span class="badge">${flags.join(" · ")}</span>`
              : null}
        </span>
      </div>
    `;
  }

  private targetsField(side: RegexSide, rule: RegexRule, index: number) {
    return html`
      <label>targets
        <ui-multiselect
          .values=${rule.targets ?? []}
          .options=${this.targetOptions(side)}
          .allowCreate=${false}
          placeholder="targets"
          @change=${(e: CustomEvent<string[]>) =>
            this.patch(side, index, { targets: e.detail as RegexTarget[] })}
        ></ui-multiselect>
      </label>
    `;
  }

  private fromFields(rule: RegexRule, index: number) {
    return html`
      <div class="grid4">
        <label>boundary begin
          <input .value=${rule.boundary_begin ?? ""} placeholder="&lt;image[^&gt;]*&gt;" @change=${(e: Event) =>
            this.patch("from_provider", index, { boundary_begin: (e.target as HTMLInputElement).value })} />
        </label>
        <label>boundary end
          <input .value=${rule.boundary_end ?? ""} placeholder="&lt;/image&gt;" @change=${(e: Event) =>
            this.patch("from_provider", index, { boundary_end: (e.target as HTMLInputElement).value })} />
        </label>
        <label>find
          <input .value=${rule.find ?? ""} @change=${(e: Event) =>
            this.patch("from_provider", index, { find: (e.target as HTMLInputElement).value })} />
        </label>
        <label>flags
          <ui-multiselect
            .values=${Array.from(rule.flags ?? "")}
            .options=${FLAG_OPTIONS}
            .allowCreate=${false}
            placeholder="flags"
            @change=${(e: CustomEvent<string[]>) =>
              this.patch("from_provider", index, { flags: e.detail.join("") })}
          ></ui-multiselect>
        </label>
      </div>
      <div class="grid2">
        <label>replace
          <input .value=${rule.replace ?? ""} @change=${(e: Event) =>
            this.patch("from_provider", index, { replace: (e.target as HTMLInputElement).value })} />
        </label>
        <label>command
          <input .value=${rule.command ?? ""} placeholder="image raw $1" @change=${(e: Event) =>
            this.patch("from_provider", index, { command: (e.target as HTMLInputElement).value })} />
        </label>
      </div>
      ${this.targetsField("from_provider", rule, index)}
      <div class="checks">
        <label><input type="checkbox" .checked=${rule.capture_once === true} @change=${(e: Event) =>
          this.patch("from_provider", index, { capture_once: (e.target as HTMLInputElement).checked })} /> capture once</label>
        <span class="muted">No boundary = one check on the whole reply at finish. With a boundary, the rule scans while streaming.</span>
      </div>
    `;
  }

  private toFields(rule: RegexRule, index: number) {
    const older = rule.older_than ?? -1;
    return html`
      <div class="grid4">
        <label>find
          <input .value=${rule.find ?? ""} @change=${(e: Event) =>
            this.patch("to_provider", index, { find: (e.target as HTMLInputElement).value })} />
        </label>
        <label>flags
          <ui-multiselect
            .values=${Array.from(rule.flags ?? "")}
            .options=${FLAG_OPTIONS}
            .allowCreate=${false}
            placeholder="flags"
            @change=${(e: CustomEvent<string[]>) =>
              this.patch("to_provider", index, { flags: e.detail.join("") })}
          ></ui-multiselect>
        </label>
      </div>
      <div class="grid2">
        <label>replace
          <input .value=${rule.replace ?? ""} @change=${(e: Event) =>
            this.patch("to_provider", index, { replace: (e.target as HTMLInputElement).value })} />
        </label>
        <label>command
          <input .value=${rule.command ?? ""} placeholder="image raw $1" @change=${(e: Event) =>
            this.patch("to_provider", index, { command: (e.target as HTMLInputElement).value })} />
        </label>
      </div>
      ${this.targetsField("to_provider", rule, index)}
      <div class="checks">
        <label><input type="checkbox" .checked=${rule.capture_once === true} @change=${(e: Event) =>
          this.patch("to_provider", index, { capture_once: (e.target as HTMLInputElement).checked })} /> capture once</label>
        <label><input type="checkbox" .checked=${rule.instruction === true} @change=${(e: Event) =>
          this.patch("to_provider", index, { instruction: (e.target as HTMLInputElement).checked })} /> instruction</label>
        <label><input type="checkbox" .checked=${rule.lore === true} @change=${(e: Event) =>
          this.patch("to_provider", index, { lore: (e.target as HTMLInputElement).checked })} /> lore</label>
        <label><input type="checkbox" .checked=${rule.scenario === true} @change=${(e: Event) =>
          this.patch("to_provider", index, { scenario: (e.target as HTMLInputElement).checked })} /> scenario</label>
        <label><input type="checkbox" .checked=${rule.history === true} @change=${(e: Event) =>
          this.patch("to_provider", index, { history: (e.target as HTMLInputElement).checked })} /> history</label>
        <label class="older">older than
          <input type="number" min="-1" .value=${String(older)} ?disabled=${rule.history !== true}
            @change=${(e: Event) =>
              this.patch("to_provider", index, { older_than: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <span class="muted">-1 = last reply + all history · 0 = all minus the last reply · x = older than turn x</span>
      </div>
    `;
  }

  private ruleForm(side: RegexSide, rule: RegexRule, index: number) {
    const expanded = !rule.id || this._expanded.has(rule.id);
    return html`
      <article class="rule">
        ${this.head(side, rule, index)}
        ${expanded
          ? html`
              <div class="fields">
                ${side === "from_provider" ? this.fromFields(rule, index) : this.toFields(rule, index)}
                <div class="row">
                  <button type="button" @click=${() => this.move(side, index, -1)}>up</button>
                  <button type="button" @click=${() => this.move(side, index, 1)}>down</button>
                  <button type="button" @click=${() => this.copyRule(side, index)}>copy</button>
                  <button type="button" @click=${() => this.copyToOther(side, index)}>
                    copy to ${side === "from_provider" ? "to provider" : "from provider"}
                  </button>
                  <button type="button" @click=${() => this.removeRule(side, index)}>delete</button>
                </div>
              </div>
            `
          : null}
      </article>
    `;
  }

  private section(side: RegexSide) {
    const rules = this.rulesOf(side);
    const from = side === "from_provider";
    return html`
      <section class="group">
        <div class="group-head">
          <strong>${from ? "from_provider" : "to_provider"}</strong>
          <span class="badge ${from ? "danger" : ""}">
            ${from ? "destructive: rewrites the saved message" : "reactive request patching, never stored"}
          </span>
          <span class="muted">${rules.length} rule(s)</span>
          <span class="spacer"></span>
          <button type="button" @click=${() => this.collapseAll(side)}>collapse all</button>
          <button type="button" @click=${() => this.expandAll(side)}>expand all</button>
          <button type="button" @click=${() => this.add(side)}>add rule</button>
        </div>
        ${rules.length
          ? rules.map((rule, index) => this.ruleForm(side, rule, index))
          : html`<span class="muted">No ${from ? "response" : "request"} rules.</span>`}
      </section>
    `;
  }

  render() {
    return html`
      <div class="muted">
        Rules run in order per section (card rules before profile rules). The
        from-provider section rewrites generated messages before they are saved;
        the to-provider section patches requests and is never stored. A command
        turns a match into an action (for example <code>image raw $1</code>).
      </div>
      ${this.section("from_provider")} ${this.section("to_provider")}
    `;
  }
}

customElements.define("regex-rules-editor", RegexRulesEditor);

declare global {
  interface HTMLElementTagNameMap {
    "regex-rules-editor": RegexRulesEditor;
  }
}
