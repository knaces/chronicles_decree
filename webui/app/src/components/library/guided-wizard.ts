import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { displayName } from "../../api/naming";
import type {
  Connection,
  GuidedCardResult,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import {
  connectionSelectOptions,
  connections,
  connectionsFor,
} from "../../state/connections";
import { cloneScenario } from "../../state/guided-scenario";
import { confirmAction } from "../overlays/prompt-dialog";
import "./guided-universe-step";
import "./guided-scenario-step";
import "./guided-greeting-step";
import "../ui/ui-stepper";

type Step = "universe" | "scenarios" | "greetings" | "review";

/**
 * Guided universe wizard: universe shell -> optional scenarios -> optional
 * greetings -> review. Every step body is the same component used standalone;
 * the final "Use draft" hands the assembled card to the normal editor.
 */
export class GuidedWizard extends LitElement {
  static properties = {
    _connection: { state: true },
    _list: { state: true },
    _step: { state: true },
    _universe: { state: true },
    _scenarios: { state: true },
    _greetingIndex: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 240;
        display: grid;
        grid-template-rows: auto auto minmax(0, 1fr) auto;
        gap: var(--space-3);
        padding: var(--space-3);
        background: var(--bg);
      }
      .head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .head h1 {
        margin: 0;
        font-size: var(--font-title);
      }
      .head .spacer {
        flex: 1;
      }
      .head .connection {
        display: flex;
        gap: 6px;
        align-items: center;
        min-width: 240px;
      }
      .head .connection select {
        min-width: 200px;
      }
      .head .close {
        width: 30px;
        height: 30px;
        padding: 0;
        font-size: 18px;
        line-height: 1;
      }
      .body {
        min-height: 0;
        overflow: auto;
        display: grid;
        place-items: start center;
      }
      .page {
        width: min(980px, 100%);
        display: grid;
        gap: var(--space-3);
        padding-bottom: var(--space-4);
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-label);
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
      }
      .scenario-row {
        display: flex;
        gap: 6px;
        align-items: center;
        padding: 5px 6px;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        cursor: pointer;
      }
      .scenario-row.selected {
        border-color: var(--accent);
        background: var(--accent-soft);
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
      .foot {
        display: flex;
        gap: var(--space-2);
        justify-content: flex-end;
        align-items: center;
        flex-wrap: wrap;
      }
      .foot .spacer {
        flex: 1;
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
    `,
  ];

  declare _connection: string;
  declare _list: Connection[];
  declare _step: Step;
  declare _universe: UniverseCard | null;
  declare _scenarios: UniverseScenario[];
  declare _greetingIndex: number;
  declare _error: string;

  private unsubscribe?: () => void;
  private closed = false;

  constructor() {
    super();
    this._connection = "0";
    this._list = [];
    this._step = "universe";
    this._universe = null;
    this._scenarios = [];
    this._greetingIndex = 0;
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = connections.subscribe((all) => this.useList(all));
    void connections
      .load()
      .then((all) => this.useList(all))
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
    if (!this._list.some((connection) => String(connection.id) === this._connection)) {
      this._connection = this._list[0] ? String(this._list[0].id) : "0";
    }
  }

  private card(): UniverseCard | null {
    if (!this._universe) return null;
    return { ...this._universe, scenarios: this._scenarios.map(cloneScenario) };
  }

  private close = async (): Promise<void> => {
    if (this.closed) return;
    if (this._universe || this._scenarios.length) {
      const ok = await confirmAction(
        "Close guided universe",
        "Close the wizard and discard the assembled draft?",
      );
      if (!ok) return;
    }
    this.closed = true;
    this.dispatchEvent(new CustomEvent("guided-close", { bubbles: true, composed: true }));
  };

  private steps() {
    const hasUniverse = Boolean(this._universe);
    const hasScenarios = this._scenarios.length > 0;
    const hasGreetings = this._scenarios.some((scenario) => (scenario.first_messages?.length ?? 0) > 0);
    return [
      {
        id: "universe",
        label: "Universe",
        description: "Shell",
        status: hasUniverse ? ("done" as const) : ("pending" as const),
      },
      {
        id: "scenarios",
        label: "Scenarios",
        description: "Optional",
        status: hasScenarios ? ("done" as const) : ("pending" as const),
        disabled: !hasUniverse,
      },
      {
        id: "greetings",
        label: "Greetings",
        description: "Optional",
        status: hasGreetings ? ("done" as const) : ("pending" as const),
        disabled: !hasUniverse,
      },
      {
        id: "review",
        label: "Review",
        description: "Use draft",
        status: hasUniverse ? ("done" as const) : ("pending" as const),
        disabled: !hasUniverse,
      },
    ];
  }

  private selectStep = (event: CustomEvent<string>): void => {
    if (!this._universe) return;
    this._step = event.detail as Step;
  };

  private back = (): void => {
    const order: Step[] = ["universe", "scenarios", "greetings", "review"];
    const index = order.indexOf(this._step);
    if (index > 0) this._step = order[index - 1];
  };

  private next = (): void => {
    const order: Step[] = ["universe", "scenarios", "greetings", "review"];
    const index = order.indexOf(this._step);
    if (index < order.length - 1) {
      if (this._step === "universe" && !this._universe) return;
      this._step = order[index + 1];
    }
  };

  private onUniverse = (event: CustomEvent<UniverseCard>): void => {
    this._universe = event.detail;
    this._step = "scenarios";
  };

  private onScenarios = (event: CustomEvent<UniverseScenario[]>): void => {
    const added = (event.detail ?? []).map(cloneScenario);
    if (!added.length) return;
    this._scenarios = [...this._scenarios, ...added];
    this._error = "";
  };

  private removeScenario(index: number): void {
    const next = [...this._scenarios];
    next.splice(index, 1);
    this._scenarios = next;
    if (this._greetingIndex >= next.length) {
      this._greetingIndex = Math.max(0, next.length - 1);
    }
  }

  private onGreetings = (event: CustomEvent<string[]>): void => {
    const scenario = this._scenarios[this._greetingIndex];
    if (!scenario) return;
    scenario.first_messages = (event.detail ?? []).map((text) => text.trim()).filter(Boolean);
    this._scenarios = [...this._scenarios];
  };

  private clearGreetings(): void {
    const scenario = this._scenarios[this._greetingIndex];
    if (!scenario) return;
    scenario.first_messages = [];
    this._scenarios = [...this._scenarios];
  }

  private useDraft = (): void => {
    const card = this.card();
    if (!card) return;
    const result: GuidedCardResult = {
      kind: "universe",
      name: card.name,
      universe: card,
    };
    this.dispatchEvent(
      new CustomEvent<GuidedCardResult>("guided-generated", {
        detail: result,
        bubbles: true,
        composed: true,
      }),
    );
    this.closed = true;
  };

  private renderUniverse() {
    return html`
      <guided-universe-step
        .connectionId=${Number(this._connection) || 0}
        .value=${this._universe}
        accept-label="Next: scenarios"
        @universe-accept=${this.onUniverse}
      ></guided-universe-step>
    `;
  }

  private renderScenarios() {
    return html`
      <p class="hint">
        Scenarios are optional. Generate one or more (each request is one scenario; the count runs
        them in parallel) or skip this step and save the universe as-is. Greetings are a later,
        optional step.
      </p>
      ${this._scenarios.length
        ? html`<div class="summary">
            ${this._scenarios.map(
              (scenario, index) => html`<div class="scenario-row">
                <span class="name">${displayName(scenario.name)}</span>
                <span class="hint">${scenario.first_messages?.length ?? 0} greeting(s)</span>
                <button
                  type="button"
                  title="remove scenario"
                  @click=${() => this.removeScenario(index)}
                >×</button>
              </div>`,
            )}
          </div>`
        : null}
      <guided-scenario-step
        .card=${this.card()}
        .connectionId=${Number(this._connection) || 0}
        .showCount=${true}
        accept-label="Add scenario"
        @scenarios-accept=${this.onScenarios}
      ></guided-scenario-step>
    `;
  }

  private renderGreetings() {
    if (!this._scenarios.length) {
      return html`
        <p class="hint">
          No scenarios yet. This optional step has nothing to greet; continue to review to save
          the universe as-is.
        </p>
      `;
    }
    const scenario = this._scenarios[this._greetingIndex] ?? this._scenarios[0];
    return html`
      <p class="hint">
        Greetings are optional. Draft a set for a scenario, or skip this step; a scenario can keep
        an empty greeting list and be filled later.
      </p>
      <div class="summary">
        ${this._scenarios.map(
          (item, index) => html`<div
            class="scenario-row ${index === this._greetingIndex ? "selected" : ""}"
            @click=${() => (this._greetingIndex = index)}
          >
            <span class="name">${displayName(item.name)}</span>
            <span class="hint">${item.first_messages?.length ?? 0} greeting(s)</span>
          </div>`,
        )}
      </div>
      ${scenario
        ? html`
            <div class="foot" style="justify-content:flex-start">
              <button type="button" @click=${this.clearGreetings}>clear greetings</button>
            </div>
            <guided-greeting-step
              .card=${this.card()}
              .scenario=${scenario}
              .connectionId=${Number(this._connection) || 0}
              .existing=${scenario.first_messages ?? []}
              accept-label="Use greetings"
              @greetings-accept=${this.onGreetings}
            ></guided-greeting-step>
          `
        : null}
    `;
  }

  private renderReview() {
    const card = this.card();
    if (!card) return html`<p class="hint">No universe yet.</p>`;
    return html`
      <p class="hint">
        Review the assembled draft. “Use draft” loads it into the normal universe editor; nothing
        is saved until you save there.
      </p>
      <div class="summary">
        <h2>${displayName(card.name)}</h2>
        ${card.note ? html`<p class="text">${card.note}</p>` : null}
        ${card.tags?.length
          ? html`<div class="tags">${card.tags.map((tag) => html`<span class="badge">${tag}</span>`)}</div>`
          : null}
        <h3>Instruction sets</h3>
        ${(card.instructions ?? []).map(
          (set) => html`<div class="rule-card">
            <h4>${set.name}</h4>
            <pre class="text">${set.instructions}</pre>
          </div>`,
        )}
        <h3>Scenarios (${this._scenarios.length})</h3>
        ${this._scenarios.length === 0
          ? html`<span class="hint">None; the universe will open without scenarios.</span>`
          : this._scenarios.map(
              (scenario) => html`<div class="rule-card">
                <h4>${displayName(scenario.name)}</h4>
                ${scenario.note ? html`<span class="hint">${scenario.note}</span>` : null}
                <pre class="text">${scenario.instruction}</pre>
                <span class="hint">${scenario.first_messages?.length ?? 0} greeting(s)</span>
              </div>`,
            )}
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
    `;
  }

  render() {
    const options = connectionSelectOptions(
      this._list,
      Number(this._connection),
      this._list.length
        ? "Choose a chat connection…"
        : "No chat connections — add one in Settings → Connections",
    );
    return html`
      <div class="head">
        <h1>Guided universe</h1>
        <span class="hint">Universe → scenarios (optional) → greetings (optional) → review</span>
        <span class="spacer"></span>
        <label class="connection">
          <span class="hint">connection</span>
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
        </label>
        <button type="button" class="close" title="close" @click=${this.close}>×</button>
      </div>
      <ui-stepper
        .steps=${this.steps()}
        .active=${this._step}
        label="Guided universe"
        @step-select=${this.selectStep}
      ></ui-stepper>
      <div class="body">
        <div class="page">
          ${this._step === "universe"
            ? this.renderUniverse()
            : this._step === "scenarios"
              ? this.renderScenarios()
              : this._step === "greetings"
                ? this.renderGreetings()
                : this.renderReview()}
        </div>
      </div>
      <div class="foot">
        <button type="button" @click=${this.close}>Cancel</button>
        ${this._step !== "universe" ? html`<button type="button" @click=${this.back}>Back</button>` : null}
        <span class="spacer"></span>
        ${this._step === "review"
          ? html`<button type="button" class="primary" ?disabled=${!this._universe} @click=${this.useDraft}>
              Use draft
            </button>`
          : html`<button
              type="button"
              class="primary"
              ?disabled=${!this._universe}
              @click=${this.next}
            >Next</button>`}
      </div>
    `;
  }
}

customElements.define("guided-wizard", GuidedWizard);

declare global {
  interface HTMLElementTagNameMap {
    "guided-wizard": GuidedWizard;
  }
}
