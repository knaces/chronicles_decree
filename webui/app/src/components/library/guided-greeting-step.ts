import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import type {
  GuidedCatalog,
  GuidedGreetingSource,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import { buildGreetingSource, fitsGuidedContext, guidedFitWarning } from "../../state/guided-scenario";
import "./guided-help";
import "../ui/ui-toggle";

type Step = "brief" | "review";

/**
 * One greeting step body for a scenario. This is the optional insertion step:
 * the host may skip it and keep an empty first_messages array. It only
 * generates greetings; it never changes the scenario instruction.
 */
export class GuidedGreetingStep extends LitElement {
  static properties = {
    card: { attribute: false },
    scenario: { attribute: false },
    connectionId: { attribute: false },
    existing: { attribute: false },
    acceptLabel: { type: String, attribute: "accept-label" },
    _brief: { state: true },
    _includeLore: { state: true },
    _includeCharacters: { state: true },
    _existing: { state: true },
    _step: { state: true },
    _drafts: { state: true },
    _busy: { state: true },
    _error: { state: true },
    _tokens: { state: true },
    _encoding: { state: true },
    _contextSize: { state: true },
    _outputCap: { state: true },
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
        display: grid;
        gap: var(--space-3);
        min-width: 0;
      }
      .lead {
        margin: 0;
        color: var(--muted);
        font-size: var(--font-label);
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
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
      .error {
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
      .greetings {
        display: grid;
        gap: 6px;
      }
      .greeting {
        display: flex;
        gap: 6px;
        align-items: flex-start;
      }
      .greeting textarea {
        flex: 1;
        min-width: 0;
        min-height: 120px;
      }
      .greeting button {
        padding: 2px 6px;
      }
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .prompt {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
      }
      .prompt summary,
      details.help summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .prompt textarea {
        min-height: 160px;
        max-height: 420px;
        font-family: var(--font-mono, monospace);
        font-size: var(--font-hint);
      }
      .prompt textarea.schema {
        min-height: 90px;
      }
      details.help {
        border-top: 1px solid var(--border);
        padding-top: 6px;
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare scenario: UniverseScenario | null;
  declare connectionId: number;
  declare existing: string[];
  declare acceptLabel: string;
  declare _brief: string;
  declare _includeLore: boolean;
  declare _includeCharacters: boolean;
  declare _existing: string[];
  declare _step: Step;
  declare _drafts: string[];
  declare _busy: boolean;
  declare _error: string;
  declare _tokens: number | null;
  declare _encoding: string;
  declare _contextSize: number;
  declare _outputCap: number;
  declare _previewBusy: boolean;
  declare _guideTemplate: string;
  declare _guideSchema: string;
  declare _catalog: GuidedCatalog | null;

  private previewTimer?: ReturnType<typeof setTimeout>;
  private previewSeq = 0;
  private requestSeq = 0;
  private baseTemplate = "";
  private baseSchema = "";
  private lastExisting: string[] = [];

  constructor() {
    super();
    this.card = null;
    this.scenario = null;
    this.connectionId = 0;
    this.existing = [];
    this.acceptLabel = "Use greetings";
    this._brief = "";
    this._includeLore = false;
    this._includeCharacters = false;
    this._existing = [];
    this._step = "brief";
    this._drafts = [];
    this._busy = false;
    this._error = "";
    this._tokens = null;
    this._encoding = "";
    this._contextSize = 0;
    this._outputCap = 0;
    this._previewBusy = false;
    this._guideTemplate = "";
    this._guideSchema = "";
    this._catalog = null;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this._includeLore = Object.keys(this.card?.lorebook ?? {}).length > 0;
    this._includeCharacters = (this.card?.characters?.length ?? 0) > 0;
    this._existing = [...(this.existing.length ? this.existing : this.scenario?.first_messages ?? [])];
    this.lastExisting = this._existing;
    void api.guided
      .get()
      .then((view) => {
        this._catalog = view.catalog;
        const guide = view.scopes.find((scope) => scope.kind === "greeting");
        if (!guide) return;
        this.baseTemplate = guide.template;
        this.baseSchema = guide.schema;
        this._guideTemplate = guide.template;
        this._guideSchema = guide.schema;
        this.schedulePreview();
      })
      .catch(() => undefined);
    this.schedulePreview();
  }

  disconnectedCallback(): void {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("existing") && this.existing !== this.lastExisting) {
      this.lastExisting = this.existing;
      this._existing = [...(this.existing ?? this.scenario?.first_messages ?? [])];
      if (this._step === "brief") this.schedulePreview();
    }
    if (changed.has("scenario")) {
      this._existing = [...(this.existing.length ? this.existing : this.scenario?.first_messages ?? [])];
      this.lastExisting = this._existing;
      this._step = "brief";
      this._drafts = [];
      this._error = "";
      this.schedulePreview();
    }
    if (changed.has("connectionId")) this.schedulePreview();
  }

  private source(): GuidedGreetingSource {
    return buildGreetingSource(this.card ?? { name: "" }, this.scenario ?? { name: "" }, {
      includeLore: this._includeLore,
      includeCharacters: this._includeCharacters,
      existing: this._existing,
    });
  }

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

  private schedulePreview(): void {
    if (this._step !== "brief") return;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this._previewBusy = true;
    this.previewTimer = setTimeout(() => void this.refreshPreview(), 350);
  }

  private async refreshPreview(): Promise<void> {
    if (this._step !== "brief" || !this.connectionId) {
      this._tokens = null;
      this._previewBusy = false;
      return;
    }
    const seq = ++this.previewSeq;
    this._previewBusy = true;
    try {
      const result = await api.guided.preview({
        kind: "greeting",
        input: this._brief,
        connection_id: this.connectionId,
        greeting: this.source(),
        ...this.promptOverrides(),
      });
      if (seq !== this.previewSeq) return;
      this._tokens = result.tokens;
      this._encoding = result.encoding;
      this._contextSize = result.context_size ?? 0;
      this._outputCap = result.output_cap ?? 0;
    } catch {
      if (seq === this.previewSeq) this._tokens = null;
    } finally {
      if (seq === this.previewSeq) this._previewBusy = false;
    }
  }

  private overContext(): boolean {
    return (
      this._tokens !== null &&
      !fitsGuidedContext(this._tokens, this._contextSize, this._outputCap)
    );
  }

  private async generate(): Promise<void> {
    if (this._busy) return;
    if (!this.connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    const seq = ++this.requestSeq;
    this._busy = true;
    this._error = "";
    try {
      const result = await api.guided.card("greeting", this._brief, this.connectionId, {
        greeting: this.source(),
        ...this.promptOverrides(),
      });
      if (seq !== this.requestSeq) return;
      const greetings = (result.greetings ?? []).map((text) => text.trim()).filter(Boolean);
      if (!greetings.length) {
        this._error = "The model returned no greetings. Try another angle.";
        return;
      }
      this._drafts = greetings;
      this._step = "review";
    } catch (err) {
      if (seq === this.requestSeq) this._error = errorMessage(err);
    } finally {
      if (seq === this.requestSeq) this._busy = false;
    }
  }

  private back = (): void => {
    this.requestSeq += 1;
    this._busy = false;
    this._step = "brief";
    this._error = "";
    this.schedulePreview();
  };

  private setGreeting(index: number, value: string): void {
    const next = [...this._drafts];
    next[index] = value;
    this._drafts = next;
  }

  private addGreeting(): void {
    this._drafts = [...this._drafts, ""];
  }

  private removeGreeting(index: number): void {
    const next = [...this._drafts];
    next.splice(index, 1);
    this._drafts = next;
  }

  private accept = (): void => {
    const greetings = this._drafts.map((text) => text.trim()).filter(Boolean);
    if (!greetings.length) {
      this._error = "Add at least one greeting, or skip this optional step.";
      return;
    }
    this.dispatchEvent(
      new CustomEvent<string[]>("greetings-accept", {
        detail: greetings,
        bubbles: true,
        composed: true,
      }),
    );
    this._drafts = [];
    this._step = "brief";
    this._error = "";
  };

  private renderBrief() {
    const loreCount = Object.keys(this.card?.lorebook ?? {}).length;
    const castCount = this.card?.characters?.length ?? 0;
    return html`
      <p class="lead">
        A greeting is the first assistant turn committed into history: the opening scene the reader
        replies to. Each greeting is a distinct entry point, not a plot outline. This step is
        optional; the scenario can keep an empty greeting list and be filled later.
      </p>
      <label class="field">
        <span>Brief (optional)</span>
        <textarea
          .value=${this._brief}
          placeholder="Late-night arrival; the keeper is missing and the regulars are deciding whether to open the doors."
          @input=${(e: Event) => {
            this._brief = (e.target as HTMLTextAreaElement).value;
            this.schedulePreview();
          }}
        ></textarea>
      </label>
      <div class="refs">
        <div class="ref-row">
          <ui-toggle
            .checked=${this._includeLore}
            .disabled=${loreCount === 0}
            .label=${`Include lore (${loreCount})`}
            @change=${(e: Event) => {
              this._includeLore = Boolean((e as CustomEvent<boolean>).detail);
              this.schedulePreview();
            }}
          ></ui-toggle>
          <ui-toggle
            .checked=${this._includeCharacters}
            .disabled=${castCount === 0}
            .label=${`Include characters (${castCount})`}
            @change=${(e: Event) => {
              this._includeCharacters = Boolean((e as CustomEvent<boolean>).detail);
              this.schedulePreview();
            }}
          ></ui-toggle>
        </div>
        ${this._existing.length
          ? html`<span class="hint">
              Existing greetings are sent as angles to avoid: ${this._existing.length}.
            </span>`
          : null}
        <div class="payload">
          <span>Payload:</span>
          <span class="tokens">
            ${this._tokens === null
              ? this._previewBusy
                ? "counting…"
                : "—"
              : `${this._tokens.toLocaleString()} tok`}
          </span>
          ${this._encoding ? html`<span>${this._encoding}</span>` : null}
          ${this._contextSize > 0
            ? html`<span>of ${this._contextSize.toLocaleString()} ctx</span>`
            : null}
          ${this.overContext()
            ? html`<span class="warn">${guidedFitWarning(this._outputCap)}</span>`
            : null}
        </div>
      </div>
      <details class="prompt">
        <summary>Prompt template (advanced)</summary>
        <p class="hint">
          Loaded from your profile guide. Edits here apply to this run only and are not saved;
          change the profile copy in Settings → Profile.
        </p>
        <label class="field">
          <span>Template</span>
          <textarea
            .value=${this._guideTemplate}
            spellcheck="false"
            @input=${(e: Event) => {
              this._guideTemplate = (e.target as HTMLTextAreaElement).value;
              this.schedulePreview();
            }}
          ></textarea>
        </label>
        <label class="field">
          <span>Schema</span>
          <textarea
            class="schema"
            .value=${this._guideSchema}
            spellcheck="false"
            @input=${(e: Event) => {
              this._guideSchema = (e.target as HTMLTextAreaElement).value;
              this.schedulePreview();
            }}
          ></textarea>
        </label>
        <div class="actions">
          <button
            type="button"
            @click=${() => {
              this._guideTemplate = this.baseTemplate;
              this._guideSchema = this.baseSchema;
              this.schedulePreview();
            }}
          >revert to profile</button>
        </div>
        <details class="help">
          <summary>Template reference</summary>
          <guided-help .catalog=${this._catalog} .kind=${"greeting"}></guided-help>
        </details>
      </details>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="actions">
        <button
          type="button"
          class="primary"
          ?disabled=${this._busy || !this.connectionId || this.overContext()}
          @click=${this.generate}
        >${this._busy ? "Drafting…" : "Generate greetings"}</button>
      </div>
    `;
  }

  private renderReview() {
    return html`
      <p class="lead">
        Review the greeting set. This replacement is optional; use it or skip the step to keep the
        scenario's current greetings (including none).
      </p>
      <div class="greetings">
        ${this._drafts.map(
          (greeting, index) => html`<div class="greeting">
            <textarea
              .value=${greeting}
              placeholder="greeting ${index + 1}"
              @input=${(e: Event) =>
                this.setGreeting(index, (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <button type="button" title="remove greeting" @click=${() => this.removeGreeting(index)}>
              ×
            </button>
          </div>`,
        )}
        <div><button type="button" @click=${this.addGreeting}>+ add greeting</button></div>
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="actions">
        <button type="button" ?disabled=${this._busy} @click=${this.back}>Back</button>
        <button type="button" class="primary" ?disabled=${this._busy} @click=${this.accept}>
          ${this.acceptLabel}
        </button>
      </div>
    `;
  }

  render() {
    return this._step === "brief" ? this.renderBrief() : this.renderReview();
  }
}

customElements.define("guided-greeting-step", GuidedGreetingStep);

declare global {
  interface HTMLElementTagNameMap {
    "guided-greeting-step": GuidedGreetingStep;
  }
}
