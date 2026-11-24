import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import type { Connection, UniverseCard, UniverseScenario } from "../../api/types";
import {
  connectionSelectOptions,
  connections,
  connectionsFor,
} from "../../state/connections";
import "./guided-greeting-step";
import "../ui/ui-dialog";

/**
 * G.Greetings: one greeting set for an existing scenario. This is the same
 * greeting step used by the scenario flow and the universe wizard; the host
 * decides whether to replace or keep the scenario's current greetings.
 */
export class GuidedGreetingForm extends LitElement {
  static properties = {
    card: { attribute: false },
    scenario: { attribute: false },
    _connection: { state: true },
    _list: { state: true },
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
        justify-content: flex-end;
        gap: var(--space-2);
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare scenario: UniverseScenario | null;
  declare _connection: string;
  declare _list: Connection[];

  private unsubscribe?: () => void;
  private closed = false;

  constructor() {
    super();
    this.card = null;
    this.scenario = null;
    this._connection = "0";
    this._list = [];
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

  private onAccepted = (event: CustomEvent<string[]>): void => {
    this.dispatchEvent(
      new CustomEvent<string[]>("guided-greetings", {
        detail: event.detail ?? [],
        bubbles: true,
        composed: true,
      }),
    );
    this.close();
  };

  render() {
    const options = connectionSelectOptions(
      this._list,
      Number(this._connection),
      this._list.length
        ? "Choose a chat connection…"
        : "No chat connections — add one in Settings → Connections",
    );
    return html`
      <ui-dialog
        .open=${true}
        heading="Draft greeting set"
        width="min(860px, 95vw)"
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
          <guided-greeting-step
            .card=${this.card}
            .scenario=${this.scenario}
            .connectionId=${Number(this._connection) || 0}
            .existing=${this.scenario?.first_messages ?? []}
            accept-label="Use greetings"
            @greetings-accept=${this.onAccepted}
          ></guided-greeting-step>
        </div>
        <div slot="footer" class="footer">
          <button type="button" @click=${this.close}>Cancel</button>
        </div>
      </ui-dialog>
    `;
  }
}

customElements.define("guided-greeting-form", GuidedGreetingForm);

declare global {
  interface HTMLElementTagNameMap {
    "guided-greeting-form": GuidedGreetingForm;
  }
}
