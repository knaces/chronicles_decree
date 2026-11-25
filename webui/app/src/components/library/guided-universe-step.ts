import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { displayName } from "../../api/naming";
import type { GuidedCatalog, UniverseCard } from "../../api/types";
import { fitsGuidedContext, guidedFitWarning } from "../../state/guided-scenario";
import "./guided-help";

type Step = "brief" | "review";

/**
 * Universe shell step body: brief -> shell draft -> review. Scenarios and
 * greetings are separate, optional steps. The host owns the connection and
 * step navigation.
 */
export class GuidedUniverseStep extends LitElement {
  static properties = {
    connectionId: { attribute: false },
    value: { attribute: false },
    acceptLabel: { type: String, attribute: "accept-label" },
    _brief: { state: true },
    _step: { state: true },
    _draft: { state: true },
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
      .summary {
        display: grid;
        gap: var(--space-2);
      }
      .summary h2 {
        margin: 0;
        font-size: var(--font-title);
      }
      .tags {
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

  declare connectionId: number;
  declare value: UniverseCard | null;
  declare acceptLabel: string;
  declare _brief: string;
  declare _step: Step;
  declare _draft: UniverseCard | null;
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
  private lastValue: UniverseCard | null = null;

  constructor() {
    super();
    this.connectionId = 0;
    this.value = null;
    this.acceptLabel = "Use universe shell";
    this._brief = "";
    this._step = "brief";
    this._draft = null;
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
    this.lastValue = this.value;
    if (this.value) {
      this._draft = this.value;
      this._step = "review";
    }
    void api.guided
      .get()
      .then((view) => {
        this._catalog = view.catalog;
        const guide = view.scopes.find((scope) => scope.kind === "universe");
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
    if (this.previewTimer) clearTimeout(this.previewTimer);
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("value") && this.value && this.value !== this.lastValue) {
      this.lastValue = this.value;
      this._draft = this.value;
      this._step = "review";
    }
    if (changed.has("connectionId")) this.schedulePreview();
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
    this._previewBusy = this._brief.trim().length > 0;
    this.previewTimer = setTimeout(() => void this.refreshPreview(), 350);
  }

  private async refreshPreview(): Promise<void> {
    if (this._step !== "brief") return;
    if (!this._brief.trim() || !this.connectionId) {
      this._tokens = null;
      this._previewBusy = false;
      return;
    }
    const seq = ++this.previewSeq;
    this._previewBusy = true;
    try {
      const result = await api.guided.preview({
        kind: "universe",
        input: this._brief,
        connection_id: this.connectionId,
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
    return this._tokens !== null && !fitsGuidedContext(this._tokens, this._contextSize, this._outputCap);
  }

  private async generate(): Promise<void> {
    if (this._busy) return;
    if (!this._brief.trim()) {
      this._error = "Describe the universe you want.";
      return;
    }
    if (!this.connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    const seq = ++this.requestSeq;
    this._busy = true;
    this._error = "";
    try {
      const result = await api.guided.card(
        "universe",
        this._brief,
        this.connectionId,
        this.promptOverrides(),
      );
      if (seq !== this.requestSeq) return;
      if (!result.universe) {
        this._error = "The model returned no universe. Try a more specific brief.";
        return;
      }
      this._draft = result.universe;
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

  private accept = (): void => {
    if (!this._draft) return;
    this.dispatchEvent(
      new CustomEvent<UniverseCard>("universe-accept", {
        detail: this._draft,
        bubbles: true,
        composed: true,
      }),
    );
  };

  private renderBrief() {
    return html`
      <p class="lead">
        This step drafts the universe shell: metadata, base instruction sets, and post
        instructions. Scenarios and greeting sets are separate, optional steps. You can save a
        universe with no scenarios.
      </p>
      <label class="field">
        <span>Brief</span>
        <textarea
          .value=${this._brief}
          placeholder="A fog-bound glass harbor with a missing lighthouse keeper and a regulars' truce that is about to break."
          @input=${(e: Event) => {
            this._brief = (e.target as HTMLTextAreaElement).value;
            this.schedulePreview();
          }}
        ></textarea>
      </label>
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
          <guided-help .catalog=${this._catalog} .kind=${"universe"}></guided-help>
        </details>
      </details>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="actions">
        <button
          type="button"
          class="primary"
          ?disabled=${this._busy || !this.connectionId || this.overContext()}
          @click=${this.generate}
        >${this._busy ? "Drafting…" : "Generate universe shell"}</button>
      </div>
    `;
  }

  private renderReview() {
    const card = this._draft;
    if (!card) return html`<p class="lead">No universe shell yet.</p>`;
    return html`
      <p class="lead">
        Review the shell. Scenarios are optional; you can add them next or save the universe as-is.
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
        <h3>Post instructions</h3>
        ${(card.post_instructions ?? []).map(
          (set) => html`<div class="rule-card">
            <h4>${set.name}</h4>
            <pre class="text">${set.instructions}</pre>
          </div>`,
        )}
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

customElements.define("guided-universe-step", GuidedUniverseStep);

declare global {
  interface HTMLElementTagNameMap {
    "guided-universe-step": GuidedUniverseStep;
  }
}
