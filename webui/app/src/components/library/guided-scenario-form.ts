import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import type { Connection, UniverseCard, UniverseScenario } from "../../api/types";
import {
  connectionSelectOptions,
  connections,
  connectionsFor,
} from "../../state/connections";
import "./guided-scenario-step";
import "./guided-greeting-step";
import "../ui/ui-dialog";
import "../ui/ui-stepper";

type Step = "scenario" | "greetings";

/**
 * G.Add two-step flow: Scenario -> Greetings (optional) -> Add.
 * Both steps are the same bodies used by the universe wizard; the host editor
 * receives the final scenario through `guided-scenario-add`.
 */
export class GuidedScenarioForm extends LitElement {
  static properties = {
    card: { attribute: false },
    _connection: { state: true },
    _list: { state: true },
    _step: { state: true },
    _scenario: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: contents;
      }
      .flow {
        display: grid;
        gap: var(--space-3);
        min-width: 0;
      }
      .connection-row {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .connection-row .field {
        flex: 1;
        min-width: 220px;
      }
      .connection-row .hint {
        width: 100%;
      }
      .footer {
        display: flex;
        gap: var(--space-2);
        justify-content: flex-end;
        flex-wrap: wrap;
        width: 100%;
      }
      .footer .spacer {
        flex: 1;
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare _connection: string;
  declare _list: Connection[];
  declare _step: Step;
  declare _scenario: UniverseScenario | null;

  private unsubscribe?: () => void;
  private closed = false;

  constructor() {
    super();
    this.card = null;
    this._connection = "0";
    this._list = [];
    this._step = "scenario";
    this._scenario = null;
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

  private close = (): void => {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new CustomEvent("guided-close", { bubbles: true, composed: true }));
  };

  private selectStep = (event: CustomEvent<string>): void => {
    if (event.detail === "greetings" && !this._scenario) return;
    this._step = event.detail as Step;
  };

  private onScenarioAccepted = (event: CustomEvent<UniverseScenario[]>): void => {
    const scenario = event.detail?.[0];
    if (!scenario) return;
    this._scenario = { ...scenario, first_messages: [] };
    this._step = "greetings";
  };

  private emitScenario(greetings: string[]): void {
    if (!this._scenario) return;
    const scenario: UniverseScenario = {
      ...this._scenario,
      first_messages: greetings.map((text) => text.trim()).filter(Boolean),
    };
    this.dispatchEvent(
      new CustomEvent<UniverseScenario>("guided-scenario-add", {
        detail: scenario,
        bubbles: true,
        composed: true,
      }),
    );
    this.close();
  }

  private onGreetingsAccepted = (event: CustomEvent<string[]>): void => {
    this.emitScenario(event.detail ?? []);
  };

  private skipGreetings = (): void => {
    this.emitScenario([]);
  };

  private backToScenario = (): void => {
    this._step = "scenario";
  };

  render() {
    const options = connectionSelectOptions(
      this._list,
      Number(this._connection),
      this._list.length
        ? "Choose a chat connection…"
        : "No chat connections — add one in Settings → Connections",
    );
    const steps = [
      { id: "scenario", label: "Scenario", description: "Situation and rules" },
      {
        id: "greetings",
        label: "Greetings",
        description: "Optional entry points",
        status: this._scenario ? ("done" as const) : ("pending" as const),
      },
    ];
    return html`
      <ui-dialog
        .open=${true}
        heading="Add a scenario"
        width="min(920px, 95vw)"
        @dialog-close=${this.close}
      >
        <div class="flow">
          <div class="connection-row">
            <label class="field">
              <span>Chat connection</span>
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
            ${this._list.length === 0
              ? html`<span class="hint">Add a chat connection in Settings → Connections.</span>`
              : null}
          </div>
          <ui-stepper
            .steps=${steps}
            .active=${this._step}
            label="Scenario creation"
            @step-select=${this.selectStep}
          ></ui-stepper>
          ${this._step === "scenario"
            ? html`<guided-scenario-step
                .card=${this.card}
                .connectionId=${Number(this._connection) || 0}
                .value=${this._scenario}
                accept-label="Next: greetings"
                @scenarios-accept=${this.onScenarioAccepted}
              ></guided-scenario-step>`
            : html`<guided-greeting-step
                .card=${this.card}
                .scenario=${this._scenario}
                .connectionId=${Number(this._connection) || 0}
                .existing=${this._scenario?.first_messages ?? []}
                accept-label="Add scenario"
                @greetings-accept=${this.onGreetingsAccepted}
              ></guided-greeting-step>`}
        </div>
        <div slot="footer" class="footer">
          <button type="button" @click=${this.close}>Cancel</button>
          <span class="spacer"></span>
          ${this._step === "greetings"
            ? html`
                <button type="button" @click=${this.backToScenario}>Back to scenario</button>
                <button type="button" class="primary" @click=${this.skipGreetings}>
                  Skip greetings & add
                </button>
              `
            : null}
        </div>
      </ui-dialog>
    `;
  }
}

customElements.define("guided-scenario-form", GuidedScenarioForm);

declare global {
  interface HTMLElementTagNameMap {
    "guided-scenario-form": GuidedScenarioForm;
  }
}
