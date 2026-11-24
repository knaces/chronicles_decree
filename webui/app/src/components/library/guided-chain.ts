import { LitElement, css, html } from "lit";
import { libraryStyles, sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { displayName } from "../../api/naming";
import type {
  Connection,
  GuidedCatalog,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import {
  connectionSelectOptions,
  connections,
  connectionsFor,
} from "../../state/connections";
import {
  GUIDED_EXAMPLE_LIMIT,
  buildGreetingSource,
  buildScenarioSource,
  cloneScenario,
  guidedTakenNames,
  sampleScenarios,
  scenarioNameError,
} from "../../state/guided-scenario";
import { confirmAction } from "../overlays/prompt-dialog";
import { toast } from "../../state/toast";
import "./scenario-fields";
import "./guided-help";
import "../ui/ui-splitter";

type ScopeKind = "universe" | "scenario" | "greeting";
type Selection = { kind: "universe" } | { kind: "scenario"; index: number };

interface PromptDraft {
  template: string;
  schema: string;
  baseTemplate: string;
  baseSchema: string;
}

function emptyPrompt(): PromptDraft {
  return { template: "", schema: "", baseTemplate: "", baseSchema: "" };
}

/**
 * The guided universe chain: universe shell -> scenarios -> greetings.
 * Generation controls and artifacts live in the sidebar; the selected artifact
 * is reviewed in the main panel. Nothing is saved here: "Use draft" emits the
 * assembled card to the universe editor's normal save path.
 */
export class GuidedChain extends LitElement {
  static properties = {
    connectionId: { attribute: false },
    _brief: { state: true },
    _connection: { state: true },
    _list: { state: true },
    _universe: { state: true },
    _scenarios: { state: true },
    _selected: { state: true },
    _scenarioBrief: { state: true },
    _count: { state: true },
    _greetingBrief: { state: true },
    _draftGreetings: { state: true },
    _draftGreetingIndex: { state: true },
    _universeBusy: { state: true },
    _scenarioBusy: { state: true },
    _greetingBusy: { state: true },
    _error: { state: true },
    _catalog: { state: true },
    _prompts: { state: true },
    _promptScope: { state: true },
    _sidebarWidth: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    libraryStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 240;
        display: grid;
        grid-template-rows: auto minmax(0, 1fr);
        gap: 8px;
        padding: 10px;
        background: var(--bg);
      }
      .chain-head {
        display: flex;
        gap: 8px;
        align-items: center;
        min-width: 0;
      }
      .chain-head h2 {
        margin: 0;
        font-size: var(--font-title);
      }
      .chain-head .spacer,
      .section-head .spacer {
        flex: 1;
      }
      .shell {
        display: flex;
        gap: 8px;
        min-height: 0;
        height: 100%;
      }
      .side-body {
        flex: 1;
        min-height: 0;
        overflow: auto;
        display: grid;
        gap: 8px;
        padding: 8px;
        align-content: start;
      }
      .side-foot {
        display: flex;
        gap: 6px;
        padding: 8px;
        border-top: 1px solid var(--border);
        flex-wrap: wrap;
      }
      .side-foot .primary {
        flex: 1;
      }
      .section {
        display: grid;
        gap: 6px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--border);
      }
      .section:last-child {
        border-bottom: 0;
      }
      .section-head {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .section-head h4,
      .greetings h3,
      .summary h3 {
        margin: 0;
        font-size: var(--font-label);
        color: var(--fg);
      }
      .section textarea,
      .section input,
      .section select {
        width: 100%;
        min-width: 0;
      }
      .section textarea {
        min-height: 70px;
        max-height: 160px;
      }
      .inline {
        display: flex;
        gap: 6px;
        align-items: center;
        font-size: var(--font-label);
      }
      .inline input {
        width: 62px;
      }
      .scenario-row {
        display: flex;
        gap: 6px;
        align-items: center;
        padding: 5px 6px;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        cursor: pointer;
      }
      .scenario-row:hover {
        background: rgba(124, 156, 255, 0.06);
      }
      .scenario-row.selected {
        border-color: var(--accent);
        background: rgba(124, 156, 255, 0.12);
      }
      .scenario-row .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .scenario-row button {
        padding: 2px 6px;
      }
      .summary {
        display: grid;
        gap: 10px;
      }
      .summary h2 {
        margin: 0;
        font-size: var(--font-title);
      }
      .summary .tags {
        display: flex;
        gap: 4px;
        flex-wrap: wrap;
      }
      .rule-card {
        display: grid;
        gap: 4px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 8px;
      }
      .rule-card h4 {
        margin: 0;
        font-size: var(--font-label);
      }
      .text {
        margin: 0;
        white-space: pre-wrap;
        word-break: break-word;
        font: inherit;
        color: var(--fg);
      }
      .greetings {
        display: grid;
        gap: 6px;
        margin-top: 12px;
        padding-top: 10px;
        border-top: 1px solid var(--border);
      }
      .greeting {
        display: flex;
        gap: 6px;
        align-items: flex-start;
      }
      .greeting textarea {
        flex: 1;
        min-width: 0;
        min-height: 90px;
      }
      .greeting button {
        padding: 2px 6px;
      }
      .scenario-detail {
        display: grid;
        gap: 8px;
      }
      .scenario-detail .detail-actions {
        display: flex;
        gap: 6px;
        justify-content: flex-end;
      }
      .prompt textarea {
        min-height: 180px;
        max-height: 420px;
        font-family: var(--font-mono, monospace);
        font-size: var(--font-hint);
      }
      .prompt textarea.schema {
        min-height: 90px;
      }
      .empty {
        display: grid;
        place-items: center;
        min-height: 240px;
        color: var(--muted);
        text-align: center;
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
    `,
  ];

  declare connectionId: number;
  declare _brief: string;
  declare _connection: string;
  declare _list: Connection[];
  declare _universe: UniverseCard | null;
  declare _scenarios: UniverseScenario[];
  declare _selected: Selection;
  declare _scenarioBrief: string;
  declare _count: number;
  declare _greetingBrief: string;
  declare _draftGreetings: string[] | null;
  declare _draftGreetingIndex: number;
  declare _universeBusy: boolean;
  declare _scenarioBusy: boolean;
  declare _greetingBusy: boolean;
  declare _error: string;
  declare _catalog: GuidedCatalog | null;
  declare _prompts: Record<ScopeKind, PromptDraft>;
  declare _promptScope: ScopeKind;
  declare _sidebarWidth: number;

  private unsubscribe?: () => void;
  private closed = false;

  constructor() {
    super();
    this.connectionId = 0;
    this._brief = "";
    this._connection = "0";
    this._list = [];
    this._universe = null;
    this._scenarios = [];
    this._selected = { kind: "universe" };
    this._scenarioBrief = "";
    this._count = 1;
    this._greetingBrief = "";
    this._draftGreetings = null;
    this._draftGreetingIndex = -1;
    this._universeBusy = false;
    this._scenarioBusy = false;
    this._greetingBusy = false;
    this._error = "";
    this._catalog = null;
    this._prompts = {
      universe: emptyPrompt(),
      scenario: emptyPrompt(),
      greeting: emptyPrompt(),
    };
    this._promptScope = "universe";
    this._sidebarWidth = 360;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = connections.subscribe((all) => this.useList(all));
    void connections
      .load()
      .then((all) => this.useList(all))
      .catch((err) => (this._error = errorMessage(err)));
    void api.guided
      .get()
      .then((view) => {
        this._catalog = view.catalog;
        const prompts = { ...this._prompts };
        for (const scope of view.scopes) {
          prompts[scope.kind] = {
            template: scope.template,
            schema: scope.schema,
            baseTemplate: scope.template,
            baseSchema: scope.schema,
          };
        }
        this._prompts = prompts;
      })
      .catch(() => undefined);
  }

  disconnectedCallback(): void {
    this.closed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private useList(all: Connection[]): void {
    this._list = connectionsFor(all, "chat");
    const wanted = this.connectionId ? String(this.connectionId) : this._connection;
    if (!this._list.some((connection) => String(connection.id) === wanted)) {
      this._connection = this._list[0] ? String(this._list[0].id) : "0";
    } else {
      this._connection = wanted;
    }
  }

  private connectionID(): number {
    return Number(this._connection) || 0;
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new CustomEvent("guided-close", { bubbles: true, composed: true }));
  }

  private universeCard(): UniverseCard | null {
    if (!this._universe) return null;
    return { ...this._universe, scenarios: this._scenarios.map(cloneScenario) };
  }

  private promptFor(scope: ScopeKind): { template?: string; schema?: string } {
    const prompt = this._prompts[scope];
    const body: { template?: string; schema?: string } = {};
    if (prompt.template !== prompt.baseTemplate && prompt.template.trim()) {
      body.template = prompt.template;
    }
    if (prompt.schema !== prompt.baseSchema && prompt.schema.trim()) {
      body.schema = prompt.schema;
    }
    return body;
  }

  private async generateUniverse(): Promise<void> {
    if (this._universeBusy) return;
    if (!this._brief.trim()) {
      this._error = "Describe the universe you want.";
      return;
    }
    const connectionId = this.connectionID();
    if (!connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    if (this._scenarios.length) {
      const ok = await confirmAction(
        "Regenerate universe",
        "Regenerating the shell clears the scenarios drafted from it. Continue?",
      );
      if (!ok) return;
    }
    this._universeBusy = true;
    this._error = "";
    try {
      const result = await api.guided.card(
        "universe",
        this._brief,
        connectionId,
        this.promptFor("universe"),
      );
      if (this.closed) return;
      if (!result.universe) {
        this._error = "The model returned no universe. Try a more specific brief.";
        return;
      }
      this._universe = result.universe;
      this._scenarios = [];
      this._draftGreetings = null;
      this._draftGreetingIndex = -1;
      this._selected = { kind: "universe" };
      this._promptScope = "scenario";
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._universeBusy = false;
    }
  }

  private async generateScenarios(): Promise<void> {
    if (this._scenarioBusy) return;
    const card = this.universeCard();
    if (!card) {
      this._error = "Generate the universe shell first.";
      return;
    }
    const brief = this._scenarioBrief.trim() || this._brief.trim();
    if (!brief) {
      this._error = "Describe the scenario (or write a universe brief to reuse).";
      return;
    }
    const connectionId = this.connectionID();
    if (!connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    const count = Math.max(1, Math.min(4, Math.round(this._count) || 1));
    const source = buildScenarioSource(card, {
      includeLore: false,
      includeCharacters: false,
      examples: sampleScenarios(this._scenarios, GUIDED_EXAMPLE_LIMIT),
      omitGreetings: true,
    });
    const overrides = this.promptFor("scenario");
    this._scenarioBusy = true;
    this._error = "";
    try {
      const results = await Promise.allSettled(
        Array.from({ length: count }, () =>
          api.guided.card("scenario", brief, connectionId, {
            scenario: source,
            ...overrides,
          }),
        ),
      );
      if (this.closed) return;
      const added: UniverseScenario[] = [];
      const failures: string[] = [];
      for (const result of results) {
        if (result.status === "fulfilled" && result.value.scenario) {
          added.push(cloneScenario(result.value.scenario));
        } else if (result.status === "fulfilled") {
          failures.push("The model returned no scenario.");
        } else {
          failures.push(errorMessage(result.reason));
        }
      }
      const taken = new Set(guidedTakenNames(card));
      let renamed = 0;
      for (const scenario of added) {
        const base = scenario.name.trim() || "scenario";
        let name = base;
        let suffix = 2;
        while (taken.has(name) || scenarioNameError(card, name)) {
          name = `${base}_${suffix++}`;
        }
        if (name !== scenario.name) {
          scenario.name = name;
          renamed += 1;
        }
        taken.add(name);
      }
      if (added.length) {
        const start = this._scenarios.length;
        this._scenarios = [...this._scenarios, ...added];
        this._selected = { kind: "scenario", index: start };
        this._promptScope = "greeting";
      }
      if (renamed) {
        toast(`renamed ${renamed} scenario(s) to avoid a name collision`, "info");
      }
      if (failures.length) {
        this._error = failures[0] + (failures.length > 1 ? ` (+${failures.length - 1} more)` : "");
      }
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._scenarioBusy = false;
    }
  }

  private async generateGreetings(index: number): Promise<void> {
    if (this._greetingBusy) return;
    const card = this.universeCard();
    const scenario = this._scenarios[index];
    if (!card || !scenario) return;
    const connectionId = this.connectionID();
    if (!connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    this._greetingBusy = true;
    this._error = "";
    this._draftGreetingIndex = index;
    try {
      const result = await api.guided.card("greeting", this._greetingBrief, connectionId, {
        greeting: buildGreetingSource(card, scenario, {
          includeLore: false,
          includeCharacters: false,
          existing: scenario.first_messages,
        }),
        ...this.promptFor("greeting"),
      });
      if (this.closed) return;
      const greetings = (result.greetings ?? []).map((text) => text.trim()).filter(Boolean);
      if (!greetings.length) {
        this._error = "The model returned no greetings. Try another angle.";
        this._draftGreetings = null;
        return;
      }
      this._draftGreetings = greetings;
    } catch (err) {
      this._error = errorMessage(err);
      this._draftGreetings = null;
    } finally {
      this._greetingBusy = false;
    }
  }

  private useGreetings(index: number): void {
    const scenario = this._scenarios[index];
    if (!scenario || !this._draftGreetings) return;
    scenario.first_messages = [...this._draftGreetings];
    this._scenarios = [...this._scenarios];
    this._draftGreetings = null;
    this._draftGreetingIndex = -1;
    toast("greetings added — use the draft to keep them in the editor", "success");
  }

  private discardGreetings = (): void => {
    this._draftGreetings = null;
    this._draftGreetingIndex = -1;
  };

  private editScenario(index: number, patch: Partial<UniverseScenario>): void {
    const next = [...this._scenarios];
    if (!next[index]) return;
    next[index] = { ...next[index], ...patch };
    this._scenarios = next;
  }

  private removeScenario(index: number): void {
    const next = [...this._scenarios];
    next.splice(index, 1);
    this._scenarios = next;
    if (this._draftGreetingIndex === index) {
      this._draftGreetings = null;
      this._draftGreetingIndex = -1;
    }
    if (this._selected.kind === "scenario") {
      if (this._selected.index === index) {
        this._selected = next.length
          ? { kind: "scenario", index: Math.min(index, next.length - 1) }
          : { kind: "universe" };
      } else if (this._selected.index > index) {
        this._selected = { kind: "scenario", index: this._selected.index - 1 };
      }
    }
  }

  private greetingList(index: number): string[] {
    if (this._draftGreetings && this._draftGreetingIndex === index) {
      return this._draftGreetings;
    }
    return this._scenarios[index]?.first_messages ?? [];
  }

  private setGreeting(index: number, at: number, value: string): void {
    if (this._draftGreetings && this._draftGreetingIndex === index) {
      const next = [...this._draftGreetings];
      next[at] = value;
      this._draftGreetings = next;
      return;
    }
    const scenario = this._scenarios[index];
    if (!scenario) return;
    const next = [...(scenario.first_messages ?? [])];
    next[at] = value;
    scenario.first_messages = next;
    this._scenarios = [...this._scenarios];
  }

  private addGreeting(index: number): void {
    if (this._draftGreetings && this._draftGreetingIndex === index) {
      this._draftGreetings = [...this._draftGreetings, ""];
      return;
    }
    const scenario = this._scenarios[index];
    if (!scenario) return;
    scenario.first_messages = [...(scenario.first_messages ?? []), ""];
    this._scenarios = [...this._scenarios];
  }

  private removeGreeting(index: number, at: number): void {
    if (this._draftGreetings && this._draftGreetingIndex === index) {
      const next = [...this._draftGreetings];
      next.splice(at, 1);
      this._draftGreetings = next;
      return;
    }
    const scenario = this._scenarios[index];
    if (!scenario) return;
    const next = [...(scenario.first_messages ?? [])];
    next.splice(at, 1);
    scenario.first_messages = next;
    this._scenarios = [...this._scenarios];
  }

  private finish(): void {
    const card = this.universeCard();
    if (!card) return;
    this.dispatchEvent(
      new CustomEvent<UniverseCard>("guided-result", {
        detail: card,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private promptDraft(): PromptDraft {
    return this._prompts[this._promptScope] ?? emptyPrompt();
  }

  private setPrompt(patch: Partial<PromptDraft>): void {
    this._prompts = {
      ...this._prompts,
      [this._promptScope]: { ...this.promptDraft(), ...patch },
    };
  }

  private renderSidebar() {
    const options = connectionSelectOptions(
      this._list,
      Number(this._connection),
      this._list.length
        ? "Choose a chat connection…"
        : "No chat connections — add one in Settings → Connections",
    );
    return html`
      <aside class="sidebar" style=${`flex-basis:${this._sidebarWidth}px`}>
        <div class="sidebar-head">
          <strong>Guided build</strong>
          <span class="spacer"></span>
          <button type="button" title="close" @click=${this.close}>×</button>
        </div>
        <div class="side-body">
          <section class="section">
            <div class="section-head">
              <h4>1. Universe shell</h4>
              ${this._universe ? html`<span class="badge">ready</span>` : null}
            </div>
            <textarea
              .value=${this._brief}
              placeholder="A fog-bound glass harbor with a missing lighthouse keeper and a regulars' truce that is about to break."
              @input=${(e: Event) => (this._brief = (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <select
              .value=${this._connection}
              @change=${(e: Event) => (this._connection = (e.target as HTMLSelectElement).value)}
            >
              ${options.map(
                (option) => html`<option value=${option.value} ?selected=${option.selected}>
                  ${option.label}
                </option>`,
              )}
            </select>
            <div class="actions">
              <button
                type="button"
                class="primary"
                ?disabled=${this._universeBusy || !this._list.length}
                @click=${this.generateUniverse}
              >
                ${this._universeBusy
                  ? "Drafting…"
                  : this._universe
                    ? "Regenerate shell"
                    : "Generate shell"}
              </button>
            </div>
            ${this._universe
              ? html`<div
                  class="scenario-row ${this._selected.kind === "universe" ? "selected" : ""}"
                  @click=${() => (this._selected = { kind: "universe" })}
                >
                  <span class="name">${displayName(this._universe.name)}</span>
                  <span class="hint">${this._universe.instructions?.length ?? 0} set(s)</span>
                </div>`
              : null}
          </section>

          <section class="section">
            <div class="section-head">
              <h4>2. Scenarios</h4>
              <span class="hint">${this._scenarios.length}</span>
            </div>
            <textarea
              .value=${this._scenarioBrief}
              placeholder="Optional scenario brief. Blank reuses the universe brief."
              @input=${(e: Event) => (this._scenarioBrief = (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <div class="ref-row">
              <label class="inline">
                count
                <input
                  type="number"
                  min="1"
                  max="4"
                  .value=${String(this._count)}
                  @change=${(e: Event) =>
                    (this._count = Number((e.target as HTMLInputElement).value) || 1)}
                />
              </label>
              <button
                type="button"
                ?disabled=${this._scenarioBusy || this._universeBusy || !this._universe || !this._list.length}
                @click=${this.generateScenarios}
              >
                ${this._scenarioBusy ? "Drafting…" : "Generate"}
              </button>
            </div>
            <span class="hint">One scenario per request; the count runs them in parallel.</span>
            <span class="hint">Accepted scenarios are sent as style examples for later requests (up to 3).</span>
            ${this._scenarios.map(
              (scenario, index) => html`<div
                class="scenario-row ${this._selected.kind === "scenario" &&
                this._selected.index === index
                  ? "selected"
                  : ""}"
                @click=${() => (this._selected = { kind: "scenario", index })}
              >
                <span class="name">${displayName(scenario.name)}</span>
                <span class="hint">${scenario.first_messages?.length ?? 0} greeting(s)</span>
                <button
                  type="button"
                  title="remove scenario"
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    this.removeScenario(index);
                  }}
                >×</button>
              </div>`,
            )}
          </section>

          <section class="section">
            <div class="section-head"><h4>3. Greetings</h4></div>
            <span class="hint">
              Select a scenario from the list, then draft its opening set in the main panel. Each
              greeting is a first-turn entry point.
            </span>
          </section>

          <details class="section prompt">
            <summary>Prompt templates (advanced)</summary>
            <span class="hint">
              Per-run edits; save your default in Settings → Profile. Blank fields use the profile
              guide.
            </span>
            <select
              .value=${this._promptScope}
              @change=${(e: Event) =>
                (this._promptScope = (e.target as HTMLSelectElement).value as ScopeKind)}
            >
              <option value="universe">universe</option>
              <option value="scenario">scenario</option>
              <option value="greeting">greeting</option>
            </select>
            <textarea
              .value=${this.promptDraft().template}
              spellcheck="false"
              placeholder="profile guide template"
              @input=${(e: Event) =>
                this.setPrompt({ template: (e.target as HTMLTextAreaElement).value })}
            ></textarea>
            <textarea
              class="schema"
              .value=${this.promptDraft().schema}
              spellcheck="false"
              placeholder="profile guide schema"
              @input=${(e: Event) =>
                this.setPrompt({ schema: (e.target as HTMLTextAreaElement).value })}
            ></textarea>
            <details class="help">
              <summary>Template reference</summary>
              <guided-help .catalog=${this._catalog} .kind=${this._promptScope}></guided-help>
            </details>
          </details>
        </div>
        <div class="side-foot">
          <button type="button" ?disabled=${!this._universe} class="primary" @click=${this.finish}>
            Use draft
          </button>
          <button type="button" @click=${this.close}>Cancel</button>
        </div>
      </aside>
    `;
  }

  private renderUniverse() {
    const card = this._universe;
    if (!card) {
      return html`<div class="empty">Generate the universe shell to begin.</div>`;
    }
    return html`
      <div class="summary">
        <h2>${displayName(card.name)}</h2>
        ${card.note ? html`<p class="text">${card.note}</p>` : null}
        ${card.tags?.length
          ? html`<div class="tags">${card.tags.map((tag) => html`<span class="badge">${tag}</span>`)}</div>`
          : null}
        ${card.example
          ? html`<h3>Universe example</h3><pre class="text">${card.example}</pre>`
          : null}
        ${card.party_example
          ? html`<h3>Party example</h3><pre class="text">${card.party_example}</pre>`
          : null}
        <h3>Instruction sets</h3>
        ${(card.instructions ?? []).length === 0
          ? html`<span class="hint">none</span>`
          : (card.instructions ?? []).map(
              (set) => html`<div class="rule-card">
                <h4>${set.name} ${set.required ? html`<span class="badge">required</span>` : null}</h4>
                ${set.note ? html`<span class="hint">${set.note}</span>` : null}
                <pre class="text">${set.instructions}</pre>
              </div>`,
            )}
        <h3>Post instructions</h3>
        ${(card.post_instructions ?? []).length === 0
          ? html`<span class="hint">none</span>`
          : (card.post_instructions ?? []).map(
              (set) => html`<div class="rule-card">
                <h4>${set.name} ${set.required ? html`<span class="badge">required</span>` : null}</h4>
                ${set.note ? html`<span class="hint">${set.note}</span>` : null}
                <pre class="text">${set.instructions}</pre>
              </div>`,
            )}
      </div>
    `;
  }

  private renderGreetings(index: number) {
    const list = this.greetingList(index);
    const draft = this._draftGreetings !== null && this._draftGreetingIndex === index;
    return html`
      <section class="greetings">
        <div class="section-head">
          <h3>Opening greetings (${list.length})</h3>
          <span class="spacer"></span>
          <button
            type="button"
            ?disabled=${this._greetingBusy || !this._list.length}
            @click=${() => this.generateGreetings(index)}
          >
            ${this._greetingBusy && this._draftGreetingIndex === index
              ? "Drafting…"
              : "Draft greetings"}
          </button>
        </div>
        <label class="field">
          <span>Greeting brief (optional)</span>
          <input
            .value=${this._greetingBrief}
            placeholder="Blank lets the scenario and universe choose the angles."
            @input=${(e: Event) => (this._greetingBrief = (e.target as HTMLInputElement).value)}
          />
        </label>
        ${draft
          ? html`<span class="hint">Model draft — edit it, then use or discard.</span>`
          : null}
        ${list.length === 0
          ? html`<span class="hint">No greetings yet.</span>`
          : list.map(
              (greeting, at) => html`<div class="greeting">
                <textarea
                  .value=${greeting}
                  placeholder="greeting ${at + 1}"
                  @input=${(e: Event) =>
                    this.setGreeting(index, at, (e.target as HTMLTextAreaElement).value)}
                ></textarea>
                <button
                  type="button"
                  title="remove greeting"
                  @click=${() => this.removeGreeting(index, at)}
                >×</button>
              </div>`,
            )}
        <div>
          <button type="button" @click=${() => this.addGreeting(index)}>+ add greeting</button>
        </div>
        ${draft
          ? html`<div class="actions">
              <button type="button" class="primary" @click=${() => this.useGreetings(index)}>
                Use these greetings
              </button>
              <button type="button" @click=${this.discardGreetings}>Discard</button>
            </div>`
          : null}
      </section>
    `;
  }

  private renderScenario(index: number) {
    const scenario = this._scenarios[index];
    if (!scenario) {
      return html`<div class="empty">Select or generate a scenario.</div>`;
    }
    return html`
      <div class="scenario-detail">
        <div class="detail-actions">
          <button type="button" @click=${() => this.removeScenario(index)}>delete scenario</button>
        </div>
        <scenario-fields
          .value=${scenario}
          hide-greetings
          @scenario-change=${(e: CustomEvent<Partial<UniverseScenario>>) =>
            this.editScenario(index, e.detail)}
        ></scenario-fields>
        ${this.renderGreetings(index)}
      </div>
    `;
  }

  render() {
    const selection = this._selected;
    const title =
      selection.kind === "universe"
        ? "Universe shell"
        : `Scenario: ${displayName(this._scenarios[selection.index]?.name ?? "")}`;
    return html`
      <div class="chain-head">
        <h2>Guided universe</h2>
        <span class="hint">
          Universe shell → scenarios → greetings. Nothing is saved until you use the draft and
          save the universe.
        </span>
        <span class="spacer"></span>
        ${this._error ? html`<span class="error">${this._error}</span>` : null}
        <button type="button" title="close" @click=${this.close}>×</button>
      </div>
      <div class="shell">
        ${this.renderSidebar()}
        <ui-splitter
          axis="x"
          .value=${this._sidebarWidth}
          min="280"
          max="560"
          default-value="360"
          storage-key="chronicles.guidedSidebarWidth"
          label="Resize the guided build panel"
          @resize=${(e: CustomEvent<number>) => (this._sidebarWidth = e.detail)}
        ></ui-splitter>
        <main class="detail">
          <div class="detail-head">
            <h3>${title}</h3>
            <span class="spacer"></span>
            ${selection.kind === "scenario"
              ? html`<button
                  type="button"
                  ?disabled=${this._greetingBusy}
                  @click=${() => this.generateGreetings(selection.index)}
                >
                  draft greetings
                </button>`
              : null}
          </div>
          <div class="detail-body">
            ${selection.kind === "universe"
              ? this.renderUniverse()
              : this.renderScenario(selection.index)}
          </div>
        </main>
      </div>
    `;
  }
}

customElements.define("guided-chain", GuidedChain);

declare global {
  interface HTMLElementTagNameMap {
    "guided-chain": GuidedChain;
  }
}
