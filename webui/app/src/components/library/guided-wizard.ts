import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { sharedStyles, uiStyles } from "../ui/styles";
import { displayName } from "../../api/naming";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import type {
  Connection,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import {
  connectionOptions,
  connections,
  connectionsFor,
} from "../../state/connections";
import {
  buildGreetingSource,
  buildScenarioSource,
  cloneScenario,
  GUIDED_EXAMPLE_LIMIT,
  sampleScenarios,
  scenarioNameError,
} from "../../state/guided-scenario";
import {
  guidedDrafts,
  guidedResultDraft,
  type GuidedRequest,
} from "../../state/guided-drafts";
import { confirmAction, promptText } from "../overlays/prompt-dialog";
import { toast } from "../../state/toast";
import "../ui/ui-picker";
import "../ui/ui-toggle";

/**
 * Guided universe workspace: the left column owns the briefs and the assembled
 * card; the right column lists every independent request with its live status
 * and candidates. An accepted draft never blocks another request.
 */
export class GuidedWizard extends LitElement {
  static properties = {
    _connection: { state: true },
    _list: { state: true },
    _universe: { state: true },
    _scenarios: { state: true },
    _selected: { state: true },
    _requests: { state: true },
    _universeBrief: { state: true },
    _scenarioBrief: { state: true },
    _greetingBrief: { state: true },
    _includeLore: { state: true },
    _includeCharacters: { state: true },
    _scenarioCount: { state: true },
    _error: { state: true },
    _saving: { state: true },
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
        grid-template-rows: auto minmax(0, 1fr) auto;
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
      .head .hint {
        max-width: 520px;
      }
      .head .connection {
        display: flex;
        gap: 6px;
        align-items: center;
        min-width: 240px;
        margin-left: auto;
      }
      .head .connection ui-picker {
        min-width: 220px;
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
        display: grid;
        grid-template-columns: minmax(300px, 380px) minmax(0, 1fr);
        gap: var(--space-3);
        overflow: hidden;
      }
      .col {
        min-height: 0;
        overflow: auto;
        display: grid;
        gap: var(--space-3);
        align-content: start;
      }
      .panel {
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
        padding: 8px;
        display: grid;
        gap: 6px;
      }
      .panel h2 {
        margin: 0;
        font-size: calc(var(--font-label) + 1px);
      }
      .panel .lead {
        margin: 0;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .panel textarea {
        min-height: 84px;
        resize: vertical;
      }
      .panel .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
        font-size: var(--font-label);
      }
      .panel .row .spacer {
        flex: 1;
      }
      .panel .actions {
        display: flex;
        gap: 6px;
        justify-content: flex-end;
        flex-wrap: wrap;
      }
      .scenario-list {
        display: grid;
        gap: 4px;
      }
      .scenario-row {
        display: flex;
        gap: 6px;
        align-items: center;
        padding: 4px 6px;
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
        padding: 1px 5px;
      }
      .request {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 8px;
        display: grid;
        gap: 6px;
      }
      .request-head {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .request-head .label {
        font-weight: 600;
      }
      .badge {
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 0 6px;
        line-height: 16px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .badge.running {
        color: var(--accent);
        border-color: var(--accent);
      }
      .badge.done {
        color: var(--success);
        border-color: var(--success);
      }
      .badge.error {
        color: var(--danger);
        border-color: var(--danger);
      }
      .request .brief {
        color: var(--muted);
        font-size: var(--font-hint);
        white-space: pre-wrap;
      }
      .request .actions {
        display: flex;
        gap: 6px;
        justify-content: flex-end;
      }
      .candidate {
        border-top: 1px solid var(--border);
        padding-top: 6px;
        display: grid;
        gap: 4px;
      }
      .candidate h4 {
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
      .empty {
        color: var(--muted);
        font-size: var(--font-label);
        padding: 12px;
        border: 1px dashed var(--border);
        border-radius: var(--radius);
      }
      .summary {
        display: grid;
        gap: 8px;
      }
      .summary h2 {
        margin: 0;
        font-size: var(--font-title);
      }
      .rule-card {
        display: grid;
        gap: 3px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
      }
      .rule-card h4 {
        margin: 0;
        font-size: var(--font-label);
      }
      .foot {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .foot .spacer {
        flex: 1;
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
      @media (max-width: 820px) {
        .body {
          grid-template-columns: 1fr;
          overflow: auto;
        }
        .col {
          overflow: visible;
        }
      }
    `,
  ];

  declare _connection: string;
  declare _list: Connection[];
  declare _universe: UniverseCard | null;
  declare _scenarios: UniverseScenario[];
  declare _selected: number;
  declare _requests: GuidedRequest[];
  declare _universeBrief: string;
  declare _scenarioBrief: string;
  declare _greetingBrief: string;
  declare _includeLore: boolean;
  declare _includeCharacters: boolean;
  declare _scenarioCount: number;
  declare _error: string;
  declare _saving: boolean;

  private unsubscribe?: () => void;
  private unsubscribeDrafts?: () => void;
  private closed = false;

  constructor() {
    super();
    this._connection = "0";
    this._list = [];
    this._universe = null;
    this._scenarios = [];
    this._selected = 0;
    this._requests = [];
    this._universeBrief = "";
    this._scenarioBrief = "";
    this._greetingBrief = "";
    this._includeLore = false;
    this._includeCharacters = false;
    this._scenarioCount = 1;
    this._error = "";
    this._saving = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    guidedDrafts.clear();
    this.unsubscribeDrafts = guidedDrafts.subscribe(() => {
      this._requests = guidedDrafts.list();
    });
    this._requests = guidedDrafts.list();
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
    this.unsubscribeDrafts?.();
    this.unsubscribeDrafts = undefined;
    guidedDrafts.clear();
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

  private connectionId(): number {
    return Number(this._connection) || 0;
  }

  private close = async (): Promise<void> => {
    if (this.closed) return;
    if (this._universe || this._scenarios.length || this._requests.length) {
      const ok = await confirmAction(
        "Close guided universe",
        "Close the workspace and discard the assembled draft?",
      );
      if (!ok) return;
    }
    this.closed = true;
    this.dispatchEvent(new CustomEvent("guided-close", { bubbles: true, composed: true }));
  };

  private startUniverse = (): void => {
    if (!this.connectionId()) {
      this._error = "Choose a chat connection.";
      return;
    }
    if (!this._universeBrief.trim()) {
      this._error = "Describe the universe you want.";
      return;
    }
    this._error = "";
    guidedDrafts.start({
      kind: "universe",
      label: "Universe shell",
      brief: this._universeBrief,
      connectionId: this.connectionId(),
    });
  };

  private startScenarios = (): void => {
    const card = this.card();
    if (!card) {
      this._error = "Accept a universe shell before drafting scenarios.";
      return;
    }
    if (!this._scenarioBrief.trim()) {
      this._error = "Describe the scenario you want.";
      return;
    }
    const count = Math.max(1, Math.min(4, Math.round(this._scenarioCount) || 1));
    const source = buildScenarioSource(card, {
      includeLore: this._includeLore,
      includeCharacters: this._includeCharacters,
      examples: sampleScenarios(card.scenarios ?? [], GUIDED_EXAMPLE_LIMIT),
    });
    this._error = "";
    for (let index = 0; index < count; index++) {
      guidedDrafts.start({
        kind: "scenario",
        label: `Scenario ${this._scenarios.length + index + 1}`,
        brief: this._scenarioBrief,
        connectionId: this.connectionId(),
        scenario: source,
      });
    }
  };

  private startGreetings = (): void => {
    const card = this.card();
    const scenario = this._scenarios[this._selected];
    if (!card || !scenario) {
      this._error = "Add a scenario before drafting greetings.";
      return;
    }
    const source = buildGreetingSource(card, scenario, {
      includeLore: this._includeLore,
      includeCharacters: this._includeCharacters,
      existing: scenario.first_messages ?? [],
    });
    this._error = "";
    guidedDrafts.start({
      kind: "greeting",
      label: `Greetings · ${displayName(scenario.name)}`,
      brief: this._greetingBrief,
      connectionId: this.connectionId(),
      greeting: source,
    });
  };

  private accept = (request: GuidedRequest): void => {
    const draft = guidedResultDraft(request.kind, request.result);
    if (draft === undefined) return;
    if (request.kind === "universe") {
      const card = draft as UniverseCard;
      this._universe = { ...card, scenarios: [] };
      this._scenarios = [];
      this._selected = 0;
      guidedDrafts.accept(request.id);
      return;
    }
    if (request.kind === "scenario") {
      const scenario = cloneScenario(draft as UniverseScenario);
      const error = scenarioNameError(this.card() ?? { name: "" }, scenario.name);
      if (error) {
        this._error = error;
        return;
      }
      this._scenarios = [...this._scenarios, scenario];
      this._selected = this._scenarios.length - 1;
      guidedDrafts.accept(request.id);
      return;
    }
    if (request.kind === "greeting") {
      const scenario = this._scenarios[this._selected];
      if (!scenario) return;
      scenario.first_messages = (draft as string[]).map((text) => text.trim()).filter(Boolean);
      this._scenarios = [...this._scenarios];
      guidedDrafts.accept(request.id);
    }
  };

  private removeScenario(index: number): void {
    const next = [...this._scenarios];
    next.splice(index, 1);
    this._scenarios = next;
    if (this._selected >= next.length) this._selected = Math.max(0, next.length - 1);
  }

  private save = async (): Promise<void> => {
    const card = this.card();
    if (!card || this._saving) return;
    let name = card.name.trim();
    if (!name) {
      this._error = "The universe needs a name.";
      return;
    }
    this._saving = true;
    this._error = "";
    try {
      let overwrite = false;
      const existing = (await api.universes.list()).universes.some((item) => item.name === name);
      if (existing) {
        const ok = await confirmAction(
          "Universe already exists",
          `A universe named "${displayName(name)}" already exists. Overwrite it?`,
          true,
          "Overwrite",
        );
        if (ok) {
          overwrite = true;
        } else {
          const next = await promptText(
            "Save as a new universe",
            "Choose a new universe name.",
            `${name} copy`,
          );
          if (!next?.trim()) return;
          name = next.trim();
        }
      }
      const saved = await api.universes.save(name, { ...card, name }, overwrite);
      toast(`saved ${displayName(saved.name)}`, "success");
      this.closed = true;
      this.dispatchEvent(
        new CustomEvent<UniverseCard>("guided-saved", {
          detail: saved,
          bubbles: true,
          composed: true,
        }),
      );
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._saving = false;
    }
  };

  private requestPreview(request: GuidedRequest) {
    const draft = guidedResultDraft(request.kind, request.result);
    if (request.status === "error") {
      return html`<div class="error">${request.error ?? "The request failed."}</div>`;
    }
    if (request.status !== "done" || draft === undefined) {
      return html`<div class="hint">
        ${request.status === "pending" ? "queued…" : "thinking…"}
      </div>`;
    }
    if (request.kind === "universe") {
      const card = draft as UniverseCard;
      return html`
        <div class="candidate">
          <h4>${displayName(card.name)}</h4>
          ${card.note ? html`<p class="text">${card.note}</p>` : null}
          ${(card.instructions ?? []).map(
            (set) => html`<div class="rule-card">
              <h4>${set.name}</h4>
              <pre class="text">${set.instructions}</pre>
            </div>`,
          )}
        </div>
      `;
    }
    if (request.kind === "scenario") {
      const scenario = draft as UniverseScenario;
      return html`
        <div class="candidate">
          <h4>${displayName(scenario.name)}</h4>
          ${scenario.note ? html`<p class="text">${scenario.note}</p>` : null}
          <pre class="text">${scenario.instruction ?? ""}</pre>
          ${scenario.post_instruction
            ? html`<pre class="text">${scenario.post_instruction}</pre>`
            : null}
        </div>
      `;
    }
    if (request.kind === "greeting") {
      return html`
        <div class="candidate">
          ${(draft as string[]).map((text) => html`<p class="text">${text}</p>`)}
        </div>
      `;
    }
    return html``;
  }

  private renderRequest(request: GuidedRequest) {
    const status = request.status === "pending" ? "queued" : request.status;
    return html`
      <div class="request">
        <div class="request-head">
          <span class="label">${request.label}</span>
          <span class="badge ${request.status}">${status}</span>
          ${request.accepted ? html`<span class="badge done">accepted</span>` : null}
          <span class="spacer"></span>
          <button type="button" title="dismiss" @click=${() => guidedDrafts.dismiss(request.id)}>
            ×
          </button>
        </div>
        <div class="brief">${request.brief || "(empty brief)"}</div>
        ${this.requestPreview(request)}
        <div class="actions">
          <button
            type="button"
            class="primary"
            ?disabled=${request.status !== "done" || request.accepted}
            @click=${() => this.accept(request)}
          >${request.accepted ? "accepted" : "accept"}</button>
        </div>
      </div>
    `;
  }

  private renderReview() {
    const card = this.card();
    if (!card) return html`<div class="empty">Accept a universe shell to review it.</div>`;
    return html`
      <div class="summary">
        <h2>${displayName(card.name)}</h2>
        ${card.note ? html`<p class="text">${card.note}</p>` : null}
        <span class="hint">
          ${this._scenarios.length} scenario(s) · saved from this workspace; no editor pass needed.
        </span>
        ${this._scenarios.map(
          (scenario) => html`<div class="rule-card">
            <h4>${displayName(scenario.name)}</h4>
            <span class="hint">${scenario.first_messages?.length ?? 0} greeting(s)</span>
          </div>`,
        )}
      </div>
    `;
  }

  render() {
    const options = connectionOptions(this._list, {
      head: [
        {
          key: "0",
          label: this._list.length
            ? "Choose a chat connection…"
            : "No chat connections — add one in Settings → Connections",
        },
      ],
      meta: ["type", "model"],
    });
    return html`
      <div class="head">
        <h1>Guided universe</h1>
        <span class="hint">Left: briefs and the assembled card. Right: every request, live.</span>
        <label class="connection">
          <span class="hint">connection</span>
          <ui-picker
            .items=${options}
            .value=${this._connection}
            searchable
            @change=${(e: CustomEvent<{ key: string | number }>) =>
              (this._connection = String(e.detail.key))}
          ></ui-picker>
        </label>
        <button type="button" class="close" title="close" @click=${this.close}>×</button>
      </div>
      <div class="body">
        <div class="col">
          <section class="panel">
            <h2>Universe shell</h2>
            <p class="lead">Metadata, instruction sets, and post instructions.</p>
            <textarea
              .value=${this._universeBrief}
              placeholder="A fog-bound glass harbor with a missing lighthouse keeper…"
              @input=${(e: Event) => (this._universeBrief = (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <div class="actions">
              <button type="button" class="primary" @click=${this.startUniverse}>Generate shell</button>
            </div>
          </section>
          <section class="panel">
            <h2>Scenarios</h2>
            <p class="lead">Optional. Each request is independent; accept them as they arrive.</p>
            <textarea
              .value=${this._scenarioBrief}
              placeholder="A quiet late-night arrival: the harbor is fogged in…"
              @input=${(e: Event) => (this._scenarioBrief = (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <div class="row">
              <ui-toggle
                .checked=${this._includeLore}
                .disabled=${Object.keys(this._universe?.lorebook ?? {}).length === 0}
                .label=${`Lore (${Object.keys(this._universe?.lorebook ?? {}).length})`}
                @change=${(e: Event) => (this._includeLore = Boolean((e as CustomEvent<boolean>).detail))}
              ></ui-toggle>
              <ui-toggle
                .checked=${this._includeCharacters}
                .disabled=${(this._universe?.characters?.length ?? 0) === 0}
                .label=${`Cast (${this._universe?.characters?.length ?? 0})`}
                @change=${(e: Event) =>
                  (this._includeCharacters = Boolean((e as CustomEvent<boolean>).detail))}
              ></ui-toggle>
              <label class="inline">
                count
                <input
                  type="number"
                  min="1"
                  max="4"
                  .value=${String(this._scenarioCount)}
                  @change=${(e: Event) =>
                    (this._scenarioCount = Number((e.target as HTMLInputElement).value) || 1)}
                />
              </label>
            </div>
            <div class="actions">
              <button type="button" @click=${this.startScenarios}>Generate scenario(s)</button>
            </div>
            ${this._scenarios.length
              ? html`<div class="scenario-list">
                  ${this._scenarios.map(
                    (scenario, index) => html`<div
                      class="scenario-row ${index === this._selected ? "selected" : ""}"
                      @click=${() => (this._selected = index)}
                    >
                      <span class="name">${displayName(scenario.name)}</span>
                      <span class="hint">${scenario.first_messages?.length ?? 0}</span>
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
                </div>`
              : null}
          </section>
          <section class="panel">
            <h2>Greetings</h2>
            <p class="lead">Optional. Generates a replacement set for the selected scenario.</p>
            <textarea
              .value=${this._greetingBrief}
              placeholder="Late-night arrival; the keeper is missing…"
              @input=${(e: Event) => (this._greetingBrief = (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <div class="actions">
              <button type="button" @click=${this.startGreetings}>Generate greetings</button>
            </div>
          </section>
          <section class="panel">
            <h2>Review</h2>
            ${this.renderReview()}
            ${this._error ? html`<div class="error">${this._error}</div>` : null}
            <div class="actions">
              <button
                type="button"
                class="primary"
                ?disabled=${!this._universe || this._saving}
                @click=${this.save}
              >${this._saving ? "saving…" : "Save universe"}</button>
            </div>
          </section>
        </div>
        <div class="col">
          ${this._requests.length
            ? repeat(
                this._requests,
                (request) => request.id,
                (request) => this.renderRequest(request),
              )
            : html`<div class="empty">No requests yet. Start with the universe shell.</div>`}
        </div>
      </div>
      <div class="foot">
        <span class="hint">Accepted drafts are kept while other requests run.</span>
        <span class="spacer"></span>
        <button type="button" @click=${this.close}>Cancel</button>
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
