import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { displayName } from "../../api/naming";
import type {
  Connection,
  GuidedCatalog,
  GuidedScenarioSource,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import {
  connectionSelectOptions,
  connections,
  connectionsFor,
} from "../../state/connections";
import {
  buildScenarioSource,
  cloneScenario,
  fitsGuidedContext,
  GUIDED_EXAMPLE_LIMIT,
  sampleScenarios,
  scenarioNameError,
} from "../../state/guided-scenario";
import "./scenario-fields";
import "./guided-help";
import "../ui/ui-toggle";

type Step = "brief" | "review";

function exampleText(scenario: UniverseScenario): string {
  const parts: string[] = [];
  if (scenario.note) parts.push(scenario.note);
  if (scenario.instruction) parts.push(scenario.instruction);
  if (scenario.post_instruction) parts.push(scenario.post_instruction);
  if (scenario.first_messages?.length) parts.push(scenario.first_messages.join("\n\n"));
  return parts.join("\n\n");
}

/**
 * G.Add: draft one scenario from the current universe references, review it in
 * the shared scenario fields, and add it to the unsaved card draft.
 */
export class GuidedScenarioForm extends LitElement {
  static properties = {
    card: { attribute: false },
    _brief: { state: true },
    _connection: { state: true },
    _list: { state: true },
    _includeLore: { state: true },
    _includeCharacters: { state: true },
    _examples: { state: true },
    _step: { state: true },
    _draft: { state: true },
    _busy: { state: true },
    _error: { state: true },
    _tokens: { state: true },
    _encoding: { state: true },
    _contextSize: { state: true },
    _previewBusy: { state: true },
    _guideTemplate: { state: true },
    _guideSchema: { state: true },
    _catalog: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 220;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.55);
      }
      .dialog {
        width: min(780px, 94vw);
        max-height: 92vh;
        overflow: auto;
        display: grid;
        gap: var(--space-2);
        padding: var(--space-3);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
        box-shadow: 0 18px 60px rgba(0, 0, 0, 0.45);
      }
      .dialog-head {
        display: flex;
        align-items: flex-start;
        gap: var(--space-2);
      }
      .dialog-head h2 {
        margin: 0;
        font-size: var(--font-title);
        min-width: 0;
      }
      .dialog-head .sub {
        color: var(--muted);
        font-size: var(--font-hint);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dialog-head .spacer {
        flex: 1;
      }
      .close {
        flex: 0 0 auto;
        width: 30px;
        height: 30px;
        padding: 0;
        line-height: 1;
        font-size: 18px;
      }
      p {
        margin: 0;
        color: var(--muted);
        font-size: var(--font-label);
      }
      textarea {
        min-height: 110px;
        resize: vertical;
        font: inherit;
      }
      .refs {
        display: grid;
        gap: var(--space-2);
        padding: var(--space-2);
        border: 1px solid var(--border);
        border-radius: var(--radius);
      }
      .ref-row {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        font-size: var(--font-label);
      }
      .example {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
      }
      .example summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .examples {
        display: grid;
        gap: 6px;
      }
      .prompt {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
      }
      .prompt summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .prompt textarea {
        min-height: 180px;
        max-height: 420px;
        font-family: var(--font-mono, monospace);
        font-size: var(--font-hint);
      }
      .prompt textarea.schema {
        min-height: 100px;
      }
      details.help {
        border-top: 1px solid var(--border);
        padding-top: 6px;
      }
      details.help summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .example pre {
        margin: 6px 0 0;
        white-space: pre-wrap;
        font: inherit;
        color: var(--fg);
        max-height: 220px;
        overflow: auto;
      }
      .payload {
        display: flex;
        gap: var(--space-2);
        align-items: baseline;
        flex-wrap: wrap;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .payload .tokens {
        color: var(--fg);
        font-weight: 600;
      }
      .payload .warn {
        color: var(--danger);
      }
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare _brief: string;
  declare _connection: string;
  declare _list: Connection[];
  declare _includeLore: boolean;
  declare _includeCharacters: boolean;
  declare _examples: UniverseScenario[];
  declare _step: Step;
  declare _draft: UniverseScenario | null;
  declare _busy: boolean;
  declare _error: string;
  declare _tokens: number | null;
  declare _encoding: string;
  declare _contextSize: number;
  declare _previewBusy: boolean;
  declare _guideTemplate: string;
  declare _guideSchema: string;
  declare _catalog: GuidedCatalog | null;

  private unsubscribe?: () => void;
  private previewTimer?: ReturnType<typeof setTimeout>;
  private previewSeq = 0;
  private requestSeq = 0;
  private closed = false;
  private lastCard: UniverseCard | null = null;
  private baseTemplate = "";
  private baseSchema = "";

  constructor() {
    super();
    this.card = null;
    this._brief = "";
    this._connection = "0";
    this._list = [];
    this._includeLore = false;
    this._includeCharacters = false;
    this._examples = [];
    this._step = "brief";
    this._draft = null;
    this._busy = false;
    this._error = "";
    this._tokens = null;
    this._encoding = "";
    this._contextSize = 0;
    this._previewBusy = false;
    this._guideTemplate = "";
    this._guideSchema = "";
    this._catalog = null;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (!changed.has("card") || this.lastCard === this.card) return;
    this.lastCard = this.card;
    // The first update is covered by connectedCallback; a later card swap
    // (same dialog reused) starts over.
    if (this.hasUpdated) this.resetForCard();
  }

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey);
    this.lastCard = this.card;
    this.resetForCard();
    this.unsubscribe = connections.subscribe((all) => this.useList(all));
    void connections
      .load()
      .then((all) => this.useList(all))
      .catch((err) => (this._error = errorMessage(err)));
    void api.guided
      .get()
      .then((view) => {
        this._catalog = view.catalog;
        const guide = view.scopes.find((scope) => scope.kind === "scenario");
        if (!guide) return;
        this.baseTemplate = guide.template;
        this.baseSchema = guide.schema;
        this._guideTemplate = guide.template;
        this._guideSchema = guide.schema;
        this.schedulePreview();
      })
      .catch(() => undefined);
  }

  disconnectedCallback(): void {
    this.closed = true;
    window.removeEventListener("keydown", this.onKey);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = undefined;
    super.disconnectedCallback();
  }

  private resetForCard(): void {
    const card = this.card;
    this._examples = sampleScenarios(card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT);
    this._includeLore = Object.keys(card?.lorebook ?? {}).length > 0;
    this._includeCharacters = (card?.characters?.length ?? 0) > 0;
    this._step = "brief";
    this._draft = null;
    this._error = "";
    this._tokens = null;
    this._encoding = "";
    this.schedulePreview();
  }

  private useList(all: Connection[]): void {
    this._list = connectionsFor(all, "chat");
    if (!this._list.some((c) => String(c.id) === this._connection)) {
      this._connection = this._list[0] ? String(this._list[0].id) : "0";
    }
    this.schedulePreview();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    this.close();
  };

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.previewSeq += 1;
    this.requestSeq += 1;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.dispatchEvent(new CustomEvent("guided-close", { bubbles: true, composed: true }));
  }

  private source(): GuidedScenarioSource {
    return buildScenarioSource(this.card ?? { name: "" }, {
      includeLore: this._includeLore,
      includeCharacters: this._includeCharacters,
      examples: this._examples,
    });
  }

  /** Per-run unsaved edits, sent only when they differ from the profile guide. */
  private promptOverrides(): { template?: string; schema?: string } {
    const body: { template?: string; schema?: string } = {};
    if (this._guideTemplate !== this.baseTemplate && this._guideTemplate.trim()) {
      body.template = this._guideTemplate;
    }
    if (this._guideSchema !== this.baseSchema && this._guideSchema.trim()) {
      body.schema = this._guideSchema;
    }
    return body;
  }

  private reroll = (): void => {
    this._examples = sampleScenarios(this.card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT);
    this.schedulePreview();
  };

  private revertPrompt = (): void => {
    this._guideTemplate = this.baseTemplate;
    this._guideSchema = this.baseSchema;
    this.schedulePreview();
  };

  private onTemplate = (e: Event): void => {
    this._guideTemplate = (e.target as HTMLTextAreaElement).value;
    this.schedulePreview();
  };

  private onSchema = (e: Event): void => {
    this._guideSchema = (e.target as HTMLTextAreaElement).value;
    this.schedulePreview();
  };

  private schedulePreview(): void {
    if (this._step !== "brief" || this.closed) return;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this._previewBusy = this._brief.trim().length > 0;
    this.previewTimer = setTimeout(() => void this.refreshPreview(), 350);
  }

  private async refreshPreview(): Promise<void> {
    if (this.closed || this._step !== "brief") return;
    if (!this._brief.trim()) {
      this._tokens = null;
      this._encoding = "";
      this._previewBusy = false;
      return;
    }
    const seq = ++this.previewSeq;
    this._previewBusy = true;
    try {
      const result = await api.guided.preview({
        kind: "scenario",
        input: this._brief,
        connection_id: Number(this._connection) || 0,
        scenario: this.source(),
        ...this.promptOverrides(),
      });
      if (this.closed || seq !== this.previewSeq) return;
      this._tokens = result.tokens;
      this._encoding = result.encoding;
      this._contextSize = result.context_size ?? 0;
    } catch {
      if (this.closed || seq !== this.previewSeq) return;
      this._tokens = null;
    } finally {
      if (!this.closed && seq === this.previewSeq) this._previewBusy = false;
    }
  }

  private onBrief = (e: Event): void => {
    this._brief = (e.target as HTMLTextAreaElement).value;
    this.schedulePreview();
  };

  private onConnection = (e: Event): void => {
    this._connection = (e.target as HTMLSelectElement).value;
    this.schedulePreview();
  };

  private onToggleLore = (e: Event): void => {
    this._includeLore = Boolean((e as CustomEvent<boolean>).detail);
    this.schedulePreview();
  };

  private onToggleCharacters = (e: Event): void => {
    this._includeCharacters = Boolean((e as CustomEvent<boolean>).detail);
    this.schedulePreview();
  };

  private overContext(): boolean {
    return this._tokens !== null && !fitsGuidedContext(this._tokens, this._contextSize);
  }

  private async generate(): Promise<void> {
    if (this._busy) return;
    if (!this._brief.trim()) {
      this._error = "Describe the scenario you want.";
      return;
    }
    const connectionId = Number(this._connection);
    if (!connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    const seq = ++this.requestSeq;
    this._busy = true;
    this._error = "";
    try {
      const result = await api.guided.card(
        "scenario",
        this._brief,
        connectionId,
        { scenario: this.source(), ...this.promptOverrides() },
      );
      if (this.closed || seq !== this.requestSeq) return;
      if (!result.scenario) {
        this._error = "The model returned no scenario. Try a more specific brief.";
        return;
      }
      this._draft = {
        ...result.scenario,
        first_messages: [...(result.scenario.first_messages ?? [])],
      };
      this._step = "review";
    } catch (err) {
      if (!this.closed && seq === this.requestSeq) this._error = errorMessage(err);
    } finally {
      if (!this.closed && seq === this.requestSeq) this._busy = false;
    }
  }

  private back = (): void => {
    this.requestSeq += 1;
    this._busy = false;
    this._step = "brief";
    this._draft = null;
    this._error = "";
    this.schedulePreview();
  };

  private add = (): void => {
    if (!this._draft) return;
    const error = scenarioNameError(this.card ?? { name: "" }, this._draft.name);
    if (error) {
      this._error = error;
      return;
    }
    this.dispatchEvent(
      new CustomEvent<UniverseScenario>("guided-scenario-add", {
        detail: cloneScenario(this._draft),
        bubbles: true,
        composed: true,
      }),
    );
  };

  private onDraftChange = (e: CustomEvent<Partial<UniverseScenario>>): void => {
    if (!this._draft) return;
    this._draft = { ...this._draft, ...e.detail };
  };

  private renderBrief() {
    const loreCount = Object.keys(this.card?.lorebook ?? {}).length;
    const castCount = this.card?.characters?.length ?? 0;
    const options = connectionSelectOptions(
      this._list,
      Number(this._connection),
      this._list.length
        ? "Choose a chat connection…"
        : "No chat connections — add one in Settings → Connections",
    );
    return html`
      <p>
        A scenario is a single-select finetune: a situation, focus, pacing, or
        opening layered onto this universe's base rules. It does not replace the
        universe. This works for broad worlds and narrow single-character
        universes alike.
      </p>
      <label class="field">
        <span>Brief</span>
        <textarea
          .value=${this._brief}
          placeholder="A quiet late-night arrival: the harbor is fogged in, the keeper is missing, and the regulars are deciding whether to open the doors."
          @input=${this.onBrief}
        ></textarea>
      </label>
      ${this._examples.length
        ? html`<div class="examples">
            <div class="ref-row">
              <span class="hint">Examples from this universe (up to 3):</span>
              <button type="button" @click=${this.reroll}>reroll</button>
            </div>
            ${this._examples.map(
              (item) => html`<details class="example">
                <summary>${item.name}</summary>
                <pre>${exampleText(item)}</pre>
              </details>`,
            )}
          </div>`
        : null}
      <div class="refs">
        <label class="field">
          <span>Chat connection</span>
          <select .value=${this._connection} @change=${this.onConnection}>
            ${options.map(
              (option) => html`<option value=${option.value} ?selected=${option.selected}>
                ${option.label}
              </option>`,
            )}
          </select>
        </label>
        <div class="ref-row">
          <ui-toggle
            .checked=${this._includeLore}
            .disabled=${loreCount === 0}
            .label=${`Include lore (${loreCount})`}
            @change=${this.onToggleLore}
          ></ui-toggle>
          <ui-toggle
            .checked=${this._includeCharacters}
            .disabled=${castCount === 0}
            .label=${`Include characters (${castCount})`}
            @change=${this.onToggleCharacters}
          ></ui-toggle>
        </div>
        <div class="payload">
          <span>Payload:</span>
          <span class="tokens">
            ${this._tokens === null
              ? this._brief.trim()
                ? this._previewBusy
                  ? "counting…"
                  : "—"
                : "—"
              : `${this._tokens.toLocaleString()} tok`}
          </span>
          ${this._encoding ? html`<span>${this._encoding}</span>` : null}
          ${this._contextSize > 0
            ? html`<span>of ${this._contextSize.toLocaleString()} ctx</span>`
            : null}
          ${this.overContext()
            ? html`<span class="warn">payload + 4,096 output exceeds the window</span>`
            : null}
        </div>
        ${this._examples.length
          ? html`<span class="hint">
              Also sent as references: ${this._examples.map((item) => item.name).join(", ")}
            </span>`
          : null}
      </div>
      <details class="prompt">
        <summary>Prompt template (advanced)</summary>
        <p class="hint">
          Loaded from your profile guide. Edits here apply to this run only and are not
          saved; change the profile copy in Settings → Profile.
        </p>
        <label class="field">
          <span>Template</span>
          <textarea
            .value=${this._guideTemplate}
            spellcheck="false"
            @input=${this.onTemplate}
          ></textarea>
        </label>
        <label class="field">
          <span>Schema</span>
          <textarea
            class="schema"
            .value=${this._guideSchema}
            spellcheck="false"
            @input=${this.onSchema}
          ></textarea>
        </label>
        <div class="actions">
          <button type="button" @click=${this.revertPrompt}>revert to profile</button>
        </div>
        <details class="help">
          <summary>Template reference</summary>
          <guided-help .catalog=${this._catalog} .kind=${"scenario"}></guided-help>
        </details>
      </details>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="actions">
        <button type="button" @click=${this.close}>Cancel</button>
        <button
          type="button"
          class="primary"
          ?disabled=${this._busy || !this._list.length || !this._brief.trim() || this.overContext()}
          @click=${this.generate}
        >
          ${this._busy ? "Drafting…" : "Generate"}
        </button>
      </div>
    `;
  }

  private renderReview() {
    return html`
      <p>Review and edit the draft. Nothing is saved until you add it and save the universe.</p>
      ${this._draft
        ? html`<scenario-fields
            .value=${this._draft}
            @scenario-change=${this.onDraftChange}
          ></scenario-fields>`
        : null}
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="actions">
        <button type="button" ?disabled=${this._busy} @click=${this.back}>Back</button>
        <button
          type="button"
          class="primary"
          ?disabled=${this._busy || !this._draft}
          @click=${this.add}
        >
          Add scenario
        </button>
      </div>
    `;
  }

  render() {
    const universe = this.card ? displayName(this.card.name) : "";
    return html`
      <section
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="guided-scenario-title"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <div class="dialog-head">
          <div>
            <h2 id="guided-scenario-title">Draft a scenario</h2>
            ${universe ? html`<div class="sub">${universe}</div>` : null}
          </div>
          <span class="spacer"></span>
          <button
            type="button"
            class="close"
            title="close"
            aria-label="Close guided scenario"
            @click=${this.close}
          >×</button>
        </div>
        ${this._step === "brief" ? this.renderBrief() : this.renderReview()}
      </section>
    `;
  }
}

customElements.define("guided-scenario-form", GuidedScenarioForm);

declare global {
  interface HTMLElementTagNameMap {
    "guided-scenario-form": GuidedScenarioForm;
  }
}
