import { LitElement, html, css, type PropertyValues } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import type { Connection, PartyTurnBasis } from "../../api/types";
import type { TriggerDraft } from "../../state/party";
import { connectionSelectOptions } from "../../state/connections";
import "../ui/ui-help";

/** Per-member party trigger editor (concurrent trigger set).
 *
 * Presentational: it owns the form and emits `save` with the parsed draft;
 * the party manager owns persistence, the open member, and error reporting.
 */
export class PartyTriggerModal extends LitElement {
  static properties = {
    name: { type: String },
    draft: { attribute: false },
    connections: { attribute: false },
    mode: { type: String },
    _always: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: contents;
      }
      .modal-overlay {
        position: fixed;
        inset: 0;
        z-index: 80;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.5);
        padding: var(--space-3);
      }
      .modal-box {
        width: min(620px, 96vw);
        max-height: 90vh;
        overflow: auto;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: var(--space-3);
        display: grid;
        gap: var(--space-2);
      }
      .head {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
      }
      .head h3 {
        flex: 1;
        margin: 0;
        font-size: calc(var(--font-label) + 1px);
      }
      form {
        display: grid;
        gap: 10px;
        min-width: 0;
      }
      section {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
        display: grid;
        gap: 6px;
        min-width: 0;
      }
      h4 {
        margin: 0;
        font-size: var(--font-hint);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
      }
      label {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      label.row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
        gap: var(--space-1);
        margin-top: 4px;
      }
      .grid label {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .hint {
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 2px 4px;
        width: 100%;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
      }
      input[type="checkbox"] {
        width: auto;
      }
      @media (max-width: 780px) {
        .grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  declare name: string;
  declare draft: TriggerDraft | null;
  declare connections: Connection[];
  declare mode: "normal" | "sticky";
  declare _always: boolean;

  constructor() {
    super();
    this.name = "";
    this.draft = null;
    this.connections = [];
    this.mode = "normal";
    this._always = false;
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("draft")) this._always = this.draft?.always ?? false;
  }

  private close = (): void => {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  };

  private reloadConnections = (): void => {
    this.dispatchEvent(new CustomEvent("reload-connections", { bubbles: true, composed: true }));
  };

  private save = (e: Event): void => {
    e.preventDefault();
    const draft = this.draft;
    if (!draft) return;
    const form = (e.target as HTMLFormElement).elements as unknown as Record<string, HTMLInputElement>;
    const next: TriggerDraft = {
      always: form["always"].checked,
      turnEvery: Number(form["turnEvery"].value) || 0,
      turnBasis: form["turnBasis"].value as PartyTurnBasis,
      probability: Number(form["probability"].value) || 0,
      keywords: form["keywords"].value,
      toggleKeywords: form["toggleKeywords"].value,
      toggleActive: form["toggleActive"].checked,
      connectionId: Number(form["connectionId"].value) || 0,
    };
    this.dispatchEvent(new CustomEvent<TriggerDraft>("save", { detail: next, bubbles: true, composed: true }));
  };

  private connectionOptions(current: number) {
    return connectionSelectOptions(
      this.connections,
      current,
      "chat connection (default)",
    ).map(
      (option) =>
        html`<option value=${option.value} ?selected=${option.selected}>${option.label}</option>`,
    );
  }

  render() {
    const draft = this.draft;
    if (!draft) return null;
    return html`
      <div
        class="modal-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.close();
        }}
      >
        <div class="modal-box" role="dialog" aria-label="Party member triggers">
          <div class="head">
            <h3>${this.name} · triggers</h3>
            <button @click=${this.close}>close</button>
          </div>
          ${this.mode === "sticky"
            ? html`<div class="hint">
                Sticky mode: keywords bring this member onstage, and the turn counter or probability only
                fire while onstage. Offstage this member manually or with an OFFSTAGE reply.
              </div>`
            : null}
          <form @submit=${this.save}>
            <section>
              <label class="check">
                <input
                  type="checkbox"
                  name="always"
                  .checked=${this._always}
                  @change=${(e: Event) => {
                    this._always = (e.target as HTMLInputElement).checked;
                  }}
                />
                Always speaks
              </label>
              <div class="hint">
                The stored default: no trigger conditions. In sticky mode this member also speaks while
                offstage. Uncheck to use the conditions below.
              </div>
            </section>
            <section>
              <h4>Turn counter</h4>
              <div class="grid">
                <label>every N turns <ui-help
                  label="every N turns"
                  text=${this.mode === "sticky"
                    ? "Turn-counter trigger: 0 disables it, 1 fires every turn, 2+ fires every N turns. In sticky mode it only fires while this member is onstage."
                    : "Turn-counter trigger: 0 disables it, 1 fires every turn, 2+ fires every N turns."}
                ></ui-help>
                  <input type="number" name="turnEvery" min="0" step="1" .value=${String(draft.turnEvery)} />
                </label>
                <label>what counts as a turn <ui-help
                  label="turn basis"
                  text="Which turns advance the counter: universe replies only, full user+party rounds, or any turn."
                ></ui-help>
                  <select name="turnBasis">
                    <option value="universe" ?selected=${draft.turnBasis === "universe"}>universe only</option>
                    <option value="round" ?selected=${draft.turnBasis === "round"}>full round rotation</option>
                    <option value="any" ?selected=${draft.turnBasis === "any"}>any turn</option>
                  </select>
                </label>
              </div>
              <div class="hint">0 = disabled · 1 = always · 2+ = every N turns.</div>
            </section>

            <section>
              <h4>Probability</h4>
              <label>chance per turn (%) <ui-help
                label="chance per turn"
                text=${this.mode === "sticky"
                  ? "Independent chance this member reacts on a turn after the turn counter and keywords miss. In sticky mode it only fires while this member is onstage."
                  : "Independent chance this member reacts on a turn after the turn counter and keywords miss."}
              ></ui-help>
                <input type="number" name="probability" min="0" max="100" step="5" .value=${String(draft.probability)} />
              </label>
            </section>

            <section>
              <h4>Single-turn keywords</h4>
              <label>keywords (comma) <ui-help
                label="single-turn keywords"
                text=${this.mode === "sticky"
                  ? "Names or nicknames that trigger a reaction on the turn they appear and bring this member back onstage. The keyword list is reset for the next turn."
                  : "Names or nicknames that trigger a reaction on the turn they appear. The keyword list is reset for the next turn."}
              ></ui-help>
                <input name="keywords" placeholder="Mira, Doc, the scout" .value=${draft.keywords} />
              </label>
              <div class="hint">Fires on the turn whose text mentions one of these names or nicknames.</div>
            </section>

            <section>
              <h4>Toggled keywords</h4>
              <label>keywords (comma) <ui-help
                label="toggled keywords"
                text=${this.mode === "sticky"
                  ? "A keyword turns this member on and brings them onstage; they stay on until manually toggled off or an OFFSTAGE reply takes them offstage."
                  : "A keyword turns the member on and keeps them on until manually toggled off or an OFFSTAGE reply removes them."}
              ></ui-help>
                <input name="toggleKeywords" placeholder="Mira, Doc" .value=${draft.toggleKeywords} />
              </label>
              <label class="row">
                <input type="checkbox" name="toggleActive" .checked=${draft.toggleActive} /> toggled on
              </label>
              <div class="hint">A keyword turns it on; manual off or an OFFSTAGE reply turns it off.</div>
            </section>

            <section>
              <h4>Connection</h4>
              <label>response connection <ui-help
                label="response connection"
                text="Connection used for this member's reactions. Blank inherits the chat party connection."
              ></ui-help>
                <select name="connectionId">
                  ${this.connectionOptions(draft.connectionId)}
                </select>
              </label>
              <button type="button" @click=${this.reloadConnections}>↻ reload connections</button>
            </section>

            <div class="actions">
              <button type="submit">save triggers</button>
              <button type="button" @click=${this.close}>cancel</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }
}

customElements.define("party-trigger-modal", PartyTriggerModal);
