import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "./styles";
import { turnStyles } from "../chat/turn-styles";
import type { ChatTurn } from "../../api/types";
import "./ui-tabs";
import "./ui-popover";
import "./ui-stepper";
import "./ui-dialog";
import "./ui-field";
import "./ui-icon";
import "./ui-picker";
import type { PickerKey } from "./ui-picker";
import "./ui-slider";
import "./ui-toggle-button";
import "../chat/turn-view";

const sampleTurn: ChatTurn = {
  id: 12,
  ts: 1718400000,
  role: "assistant",
  member: null,
  text: "The lantern gutters. \"You came anyway,\" she says, and the rain answers for you.",
  position: 1000,
  origin: "universe",
  compressed: false,
  meta: {
    group_id: "ui-kit",
    owner_kind: "universe",
    target_kind: "user",
    source: "llm",
    extra: { reasoning: "Keep the scene tense; she expected the player to stay away." },
  },
};

// Living reference for the shared UI system: tokens, controls, field/section
// primitives, and the shared message shape. Open with ?window=ui-kit. New UI
// should look like this page before it grows its own local CSS.
export class UiKit extends LitElement {
  static properties = {
    _tab: { state: true },
    _popoverOpen: { state: true },
    _popoverAnchor: { attribute: false },
    _step: { state: true },
    _dialogOpen: { state: true },
    _slider: { state: true },
    _toggleButton: { state: true },
    _picker: { state: true },
    _pickerMulti: { state: true },
    _pickerTags: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    turnStyles,
    css`
      :host {
        display: block;
        padding: var(--space-4);
        overflow: auto;
      }
      .kit {
        display: grid;
        gap: 18px;
        max-width: 980px;
        margin: 0 auto;
      }
      .kit-head h1 {
        margin: 0 0 4px;
        font-size: 20px;
      }
      .kit-head p {
        margin: 0;
        color: var(--muted);
        font-size: var(--font-label);
        line-height: 1.5;
      }
      .row {
        align-items: center;
      }
      .swatches {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
        gap: var(--space-2);
      }
      .swatch {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .swatch span {
        display: block;
        height: 28px;
      }
      .swatch code {
        display: block;
        padding: 4px 6px;
      }
      .demo-turn {
        display: grid;
        gap: 0;
      }
    `,
  ];

  declare _tab: string;
  declare _popoverOpen: boolean;
  declare _popoverAnchor: HTMLElement | null;
  declare _step: string;
  declare _dialogOpen: boolean;
  declare _slider: number;
  declare _toggleButton: boolean;
  declare _picker: string;
  declare _pickerMulti: string[];
  declare _pickerTags: string[];

  constructor() {
    super();
    this._tab = "fields";
    this._popoverOpen = false;
    this._popoverAnchor = null;
    this._step = "universe";
    this._dialogOpen = false;
    this._slider = 40;
    this._toggleButton = true;
    this._picker = "gpt-4o";
    this._pickerMulti = ["turn", "keyword"];
    this._pickerTags = ["openai", "vision"];
  }

  render() {
    return html`
      <div class="kit">
        <div class="kit-head">
          <h1>UI kit</h1>
          <p>
            Shared tokens and primitives from <code>components/ui/styles.ts</code>.
            Controls inherit <code>sharedStyles</code>; layout composes
            <code>uiStyles</code>; message rows use <code>turn-view</code> +
            <code>turn-styles</code>. A screen with its own copies of this CSS
            should migrate here first. Every theme token falls back to a
            document-level <code>--ui-*</code> variable, so
            <strong>Settings → Appearance</strong> (or custom CSS) can retheme
            the whole app without editing components.
          </p>
        </div>

        <section class="section">
          <div class="section-head"><h2 class="section-title">Theme tokens</h2></div>
          <div class="section-body">
            <div class="swatches">
              ${[
                ["--bg", "var(--bg)"],
                ["--panel", "var(--panel)"],
                ["--panel-raised", "var(--panel-raised)"],
                ["--border", "var(--border)"],
                ["--accent", "var(--accent)"],
                ["--accent-soft", "var(--accent-soft)"],
                ["--danger", "var(--danger)"],
                ["--success", "var(--success)"],
                ["--dialogue", "var(--dialogue)"],
                ["--muted", "var(--muted)"],
              ].map(
                ([name, value]) => html`<div class="swatch">
                  <span style="background:${value}"></span>
                  <code>${name}</code>
                </div>`,
              )}
            </div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Buttons</h2>
            <span class="hint">variants + states</span>
          </div>
          <div class="section-body">
            <div class="row">
              <button>default</button>
              <button class="primary">primary</button>
              <button class="danger">danger</button>
              <button class="ghost">ghost</button>
              <button disabled>disabled</button>
              <button class="icon" title="icon button">✎</button>
            </div>
            <div class="hint">Actions live in an <code>.actions-bar</code>; use the spacer to push destructive actions right.</div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Fields</h2>
            <span class="hint">label, hint, error, grids</span>
          </div>
          <div class="section-body">
            <div class="grid-2">
              <label class="field">
                <span>Name</span>
                <input placeholder="Mira" />
              </label>
              <label class="field">
                <span>Mode</span>
                <select>
                  <option>grouped</option>
                  <option>individual</option>
                </select>
              </label>
              <label class="field full">
                <span>Description</span>
                <textarea placeholder="Prompt text…"></textarea>
                <span class="field-hint">Multi-line content; the editor auto-grows in message rows.</span>
              </label>
              <label class="field">
                <span>Probability</span>
                <input type="number" min="0" max="100" value="40" />
                <span class="field-hint">Blank means off.</span>
              </label>
              <div class="field">
                <span>Error state</span>
                <input value="bad value" />
                <span class="field-error">That value is not allowed.</span>
              </div>
            </div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Boxed field, icons, slider, toggle button</h2>
            <span class="hint">IftaLabel wrapper and the control primitives</span>
          </div>
          <div class="section-body">
            <div class="grid-2">
              <ui-field
                variant="boxed"
                label="Username"
                help="The label sits inside the field border."
                hint="Boxed is the requested label-wrapper shape."
              >
                <input placeholder="Mira" />
              </ui-field>
              <div class="field">
                <span>Icons</span>
                <div class="row">
                  <ui-icon name="chevron-down" label="chevron"></ui-icon>
                  <ui-icon name="check" label="check"></ui-icon>
                  <ui-icon name="search" label="search"></ui-icon>
                  <ui-icon name="edit" label="edit"></ui-icon>
                  <ui-icon name="trash" label="trash"></ui-icon>
                  <ui-icon name="info" label="info"></ui-icon>
                  <ui-icon name="warning" label="warning"></ui-icon>
                </div>
                <span class="field-hint">Inline SVG; inherits currentColor.</span>
              </div>
              <div class="field">
                <span>Slider</span>
                <ui-slider
                  .value=${this._slider}
                  min="0"
                  max="100"
                  step="5"
                  show-value
                  label="keep rate"
                  @input=${(e: CustomEvent<number>) => (this._slider = e.detail)}
                ></ui-slider>
              </div>
              <div class="field">
                <span>Toggle button</span>
                <div class="row">
                  <ui-toggle-button
                    .checked=${this._toggleButton}
                    .onLabel=${"on"}
                    .offLabel=${"off"}
                    label="demo toggle"
                    @change=${(e: CustomEvent<boolean>) => (this._toggleButton = e.detail)}
                  ></ui-toggle-button>
                  <span class="hint">${this._toggleButton ? "pressed" : "not pressed"}</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Picker modes</h2>
            <span class="hint">one core: single, editable single, multi, tags</span>
          </div>
          <div class="section-body">
            <div class="grid">
              <ui-field label="Single" help="Pick one catalog entry; search filters the menu.">
                <ui-picker
                  searchable
                  .value=${this._pickerMulti[0] ?? ""}
                  .items=${[
                    { key: "turn", label: "turn", meta: "scene turns" },
                    { key: "keyword", label: "keyword", meta: "BM25 matches" },
                    { key: "probability", label: "probability", meta: "weighted sample" },
                  ]}
                  placeholder="choose a mode…"
                ></ui-picker>
              </ui-field>
              <ui-field label="Editable single" help="Pick a catalog entry or type a custom id.">
                <ui-picker
                  create
                  .value=${this._picker}
                  .items=${[
                    {
                      key: "gpt-4o",
                      label: "gpt-4o",
                      meta: "OpenAI · 128k ctx",
                      tooltip: "OpenAI flagship multimodal model.",
                      actions: [{ label: "copy", title: "copy the model id" }],
                    },
                    {
                      key: "claude-sonnet",
                      label: "claude-sonnet",
                      meta: "Anthropic · 200k ctx",
                      actions: [{ label: "copy", title: "copy the model id" }],
                    },
                    {
                      key: "local",
                      label: "local model",
                      meta: "KoboldCpp",
                      disabled: true,
                    },
                  ]}
                  placeholder="choose or type a model id…"
                  no-results-text="No matching models."
                  @change=${(e: CustomEvent<{ key: string | number }>) =>
                    (this._picker = String(e.detail.key))}
                ></ui-picker>
              </ui-field>
              <ui-field label="Multi" help="Fixed option set; values are chips.">
                <ui-picker
                  multiple
                  .values=${this._pickerMulti}
                  .items=${[
                    { key: "turn", label: "turn" },
                    { key: "keyword", label: "keyword" },
                    { key: "probability", label: "probability" },
                  ]}
                  placeholder="add a filter…"
                  @change=${(e: CustomEvent<PickerKey[]>) =>
                    (this._pickerMulti = e.detail.map(String))}
                ></ui-picker>
              </ui-field>
              <ui-field label="Tags" help="Multi plus free-form creation.">
                <ui-picker
                  multiple
                  create
                  .values=${this._pickerTags}
                  .items=${["openai", "anthropic", "vision", "local"]}
                  placeholder="add a tag…"
                  @change=${(e: CustomEvent<PickerKey[]>) =>
                    (this._pickerTags = e.detail.map(String))}
                ></ui-picker>
              </ui-field>
            </div>
            <div class="hint">Value: <code>${this._picker}</code></div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Checks and badges</h2>
            <span class="hint">concurrent options, status</span>
          </div>
          <div class="section-body">
            <div class="check-grid">
              <label class="check-row"><input type="checkbox" checked /> enabled</label>
              <label class="check-row"><input type="checkbox" /> transient</label>
              <label class="check-row"><input type="checkbox" /> ignore budget</label>
            </div>
            <div class="row">
              <span class="badge accent">every turn</span>
              <span class="badge">2 keywords</span>
              <span class="badge danger">disabled</span>
              <span class="badge">transient</span>
            </div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Trigger group</h2>
            <span class="hint">numbered priority sections</span>
          </div>
          <div class="section-body">
            <div class="group">
              <div class="group-head">
                <span class="group-index">1</span>
                <span class="group-title">turn cadence</span>
                <span class="hint">fires from the turn count alone</span>
              </div>
              <div class="grid-2">
                <label class="field">
                  <span>cadence</span>
                  <select><option>every turn</option><option>every N turns</option><option>off</option></select>
                </label>
              </div>
            </div>
            <div class="group">
              <div class="group-head">
                <span class="group-index">2</span>
                <span class="group-title">keyword / score match</span>
                <span class="hint">scans the scoped window</span>
              </div>
              <label class="field">
                <span>keywords</span>
                <input value="lantern, rain" />
              </label>
            </div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Tabs</h2>
            <span class="hint">roving keyboard focus</span>
          </div>
          <div class="section-body">
            <ui-tabs
              .tabs=${[
                { id: "fields", label: "Fields" },
                { id: "messages", label: "Messages" },
              ]}
              .active=${this._tab}
              panelPrefix="ui-kit-"
              @tab-change=${(e: CustomEvent<string>) => (this._tab = e.detail)}
            ></ui-tabs>
            <div class="hint">Selected tab: <code>${this._tab}</code></div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Stepper</h2>
            <span class="hint">ordered multi-page progress; not tabs</span>
          </div>
          <div class="section-body">
            <ui-stepper
              .steps=${[
                { id: "universe", label: "Universe", description: "Shell", status: "done" },
                { id: "scenarios", label: "Scenarios", description: "One or more", status: "done" },
                { id: "greetings", label: "Greetings", description: "Entry points", status: "error" },
                { id: "review", label: "Review", status: "pending" },
              ]}
              .active=${this._step}
              label="Guided creation"
              @step-select=${(e: CustomEvent<string>) => (this._step = e.detail)}
            ></ui-stepper>
            <div class="hint">
              Active step: <code>${this._step}</code>. The component owns status/progress only;
              the host owns the page body and validation.
            </div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Dialog</h2>
            <span class="hint">one modal shell; controlled open state</span>
          </div>
          <div class="section-body">
            <div class="row">
              <button @click=${() => (this._dialogOpen = true)}>open dialog</button>
              <span class="hint">
                Focus is trapped and restored; Escape and the close button emit
                <code>dialog-close</code>. Backdrop closing is opt-in.
              </span>
            </div>
            <ui-dialog
              .open=${this._dialogOpen}
              heading="Dialog demo"
              width="min(520px, 94vw)"
              close-on-backdrop
              @dialog-close=${() => (this._dialogOpen = false)}
            >
              <p class="hint">
                Arbitrary body content goes in the default slot. Footer actions go in the
                <code>footer</code> slot.
              </p>
              <label class="field">
                <span>Example field</span>
                <input placeholder="inside the dialog" />
              </label>
              <button
                slot="footer"
                class="primary"
                @click=${() => (this._dialogOpen = false)}
              >close</button>
            </ui-dialog>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Popover</h2>
            <span class="hint">anchored, dismissible panel</span>
          </div>
          <div class="section-body">
            <div class="row">
              <button
                @click=${(e: Event) => {
                  this._popoverAnchor = e.currentTarget as HTMLElement;
                  this._popoverOpen = true;
                }}
              >open popover</button>
              <span class="hint">
                Outside click or Escape closes it; the owner keeps <code>open</code> and listens
                for <code>popover-close</code>.
              </span>
            </div>
            <ui-popover
              .open=${this._popoverOpen}
              .anchor=${this._popoverAnchor}
              placement="bottom-start"
              label="Popover demo"
              @popover-close=${() => (this._popoverOpen = false)}
            >
              <strong>Anchored panel</strong>
              <p class="hint">
                Use it for full text behind a truncated row, quick actions, or other transient
                content that should not join the page layout.
              </p>
              <div class="row">
                <button class="ghost" @click=${() => (this._popoverOpen = false)}>close</button>
              </div>
            </ui-popover>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Message row</h2>
            <span class="hint">shared by history and the tail</span>
          </div>
          <div class="section-body demo-turn">
            <turn-view .turn=${sampleTurn} .editable=${false} .actionsVisible=${true}>
              <div slot="actions" class="row tight">
                <button class="ghost">details</button>
                <button class="ghost">edit</button>
              </div>
            </turn-view>
          </div>
        </section>

        <section class="section">
          <div class="section-head"><h2 class="section-title">Empty state</h2></div>
          <div class="section-body">
            <div class="empty-state">No matching entries. Create one or adjust the filters.</div>
          </div>
        </section>
      </div>
    `;
  }
}

customElements.define("ui-kit", UiKit);
