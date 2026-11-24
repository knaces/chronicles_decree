import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { displayName } from "../../api/naming";
import type {
  Connection,
  GuidedCatalog,
  GuidedGreetingSource,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import {
  connectionSelectOptions,
  connections,
  connectionsFor,
} from "../../state/connections";
import {
  buildGreetingSource,
  fitsGuidedContext,
  GUIDED_GREETING_RESERVE,
} from "../../state/guided-scenario";
import "../ui/ui-toggle";
import "./guided-help";

type Step = "brief" | "review";

/**
 * G.Greeting: draft the first-turn entry points for one scenario. The result is
 * a first_messages array the host can replace or append; nothing is saved here.
 */
export class GuidedGreetingForm extends LitElement {
  static properties = {
    card: { attribute: false },
    scenario: { attribute: false },
    _brief: { state: true },
    _connection: { state: true },
    _list: { state: true },
    _includeLore: { state: true },
    _includeCharacters: { state: true },
    _existing: { state: true },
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
        z-index: 221;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.55);
      }
      .dialog {
        width: min(820px, 94vw);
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
        min-height: 90px;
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
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
        white-space: pre-wrap;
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
      details.help summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--font-label);
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare scenario: UniverseScenario | null;
  declare _brief: string;
  declare _connection: string;
  declare _list: Connection[];
  declare _includeLore: boolean;
  declare _includeCharacters: boolean;
  declare _existing: string[];
  declare _step: Step;
  declare _draft: string[];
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
  private baseTemplate = "";
  private baseSchema = "";

  constructor() {
    super();
    this.card = null;
    this.scenario = null;
    this._brief = "";
    this._connection = "0";
    this._list = [];
    this._includeLore = false;
    this._includeCharacters = false;
    this._existing = [];
    this._step = "brief";
    this._draft = [];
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

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey);
    this._includeLore = Object.keys(this.card?.lorebook ?? {}).length > 0;
    this._includeCharacters = (this.card?.characters?.length ?? 0) > 0;
    this._existing = [...(this.scenario?.first_messages ?? [])];
    this.unsubscribe = connections.subscribe((all) => this.useList(all));
    void connections
      .load()
      .then((all) => this.useList(all))
      .catch((err) => (this._error = errorMessage(err)));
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
      })
      .catch(() => undefined);
    this.schedulePreview();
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
    if (this._step !== "brief" || this.closed) return;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this._previewBusy = true;
    this.previewTimer = setTimeout(() => void this.refreshPreview(), 350);
  }

  private async refreshPreview(): Promise<void> {
    if (this.closed || this._step !== "brief") return;
    const seq = ++this.previewSeq;
    this._previewBusy = true;
    try {
      const result = await api.guided.preview({
        kind: "greeting",
        input: this._brief,
        connection_id: Number(this._connection) || 0,
        greeting: this.source(),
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
    return (
      this._tokens !== null &&
      !fitsGuidedContext(this._tokens, this._contextSize, GUIDED_GREETING_RESERVE)
    );
  }

  private async generate(): Promise<void> {
    if (this._busy) return;
    const connectionId = Number(this._connection);
    if (!connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    const seq = ++this.requestSeq;
    this._busy = true;
    this._error = "";
    try {
      const result = await api.guided.card("greeting", this._brief, connectionId, {
        greeting: this.source(),
        ...this.promptOverrides(),
      });
      if (this.closed || seq !== this.requestSeq) return;
      const greetings = result.greetings ?? [];
      if (!greetings.length) {
        this._error = "The model returned no greetings. Try another angle.";
        return;
      }
      this._draft = [...greetings];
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
    this._draft = [];
    this._error = "";
    this.schedulePreview();
  };

  private setGreeting(index: number, value: string): void {
    const draft = [...this._draft];
    draft[index] = value;
    this._draft = draft;
  }

  private addGreeting(): void {
    this._draft = [...this._draft, ""];
  }

  private removeGreeting(index: number): void {
    const draft = [...this._draft];
    draft.splice(index, 1);
    this._draft = draft;
  }

  private use = (): void => {
    const greetings = this._draft.map((text) => text.trim()).filter(Boolean);
    if (!greetings.length) {
      this._error = "Add at least one greeting.";
      return;
    }
    this.dispatchEvent(
      new CustomEvent<string[]>("guided-greetings", {
        detail: greetings,
        bubbles: true,
        composed: true,
      }),
    );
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
        A greeting is the first assistant turn committed into history: the opening scene the
        reader replies to. Each greeting is a distinct entry point, not a plot outline. The brief
        is optional; leave it empty to let the scenario and universe decide the angles.
      </p>
      <label class="field">
        <span>Brief (optional)</span>
        <textarea
          .value=${this._brief}
          placeholder="Late-night arrival; the keeper is missing and the regulars are deciding whether to open the doors."
          @input=${this.onBrief}
        ></textarea>
      </label>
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
        ${this._existing.length
          ? html`<span class="hint">
              Existing greetings are sent as "avoid repeating these angles":
              ${this._existing.length}.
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
            ? html`<span class="warn">payload + 1,024 output exceeds the window</span>`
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
          >
            revert to profile
          </button>
        </div>
        <details class="help">
          <summary>Template reference</summary>
          <guided-help .catalog=${this._catalog} .kind=${"greeting"}></guided-help>
        </details>
      </details>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="actions">
        <button type="button" @click=${this.close}>Cancel</button>
        <button
          type="button"
          class="primary"
          ?disabled=${this._busy || !this._list.length || this.overContext()}
          @click=${this.generate}
        >
          ${this._busy ? "Drafting…" : "Generate greetings"}
        </button>
      </div>
    `;
  }

  private renderReview() {
    const scenarioName = this.scenario ? displayName(this.scenario.name) : "";
    return html`
      <p>
        ${scenarioName ? html`Opening greetings for <strong>${scenarioName}</strong>. ` : null}
        Edit them, then use the set on the unsaved card draft.
      </p>
      <div class="greetings">
        ${this._draft.map(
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
        <button type="button" class="primary" ?disabled=${this._busy} @click=${this.use}>
          Use greetings
        </button>
      </div>
    `;
  }

  render() {
    const universe = this.card ? displayName(this.card.name) : "";
    const scenario = this.scenario ? displayName(this.scenario.name) : "";
    return html`
      <section
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="guided-greeting-title"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <div class="dialog-head">
          <div>
            <h2 id="guided-greeting-title">Draft greeting set</h2>
            <div class="sub">${[universe, scenario].filter(Boolean).join(" · ")}</div>
          </div>
          <span class="spacer"></span>
          <button
            type="button"
            class="close"
            title="close"
            aria-label="Close guided greetings"
            @click=${this.close}
          >×</button>
        </div>
        ${this._step === "brief" ? this.renderBrief() : this.renderReview()}
      </section>
    `;
  }
}

customElements.define("guided-greeting-form", GuidedGreetingForm);

declare global {
  interface HTMLElementTagNameMap {
    "guided-greeting-form": GuidedGreetingForm;
  }
}
