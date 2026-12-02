// Instruction/scenario rules context of the universe editor: the collapsible
// rule cards, per-row collapse state, and the add/move/remove/patch actions.
// The element owns the draft; these functions render and call back into it.
import { html } from "lit";
import type { InstructionSet, UniverseScenario } from "../../api/types";
import { scopeSummary } from "./instruction-scope";
import "./scenario-fields";

export type InstructionKind = "instructions" | "post_instructions";
/** Sections whose cards collapse to a header row (one index-keyed map). */
export type CollapseKind = InstructionKind | "scenarios";

/** State and callbacks the rules views read from `universe-editor`. */
export interface UniverseRulesHost {
  _collapsedRows: Record<string, boolean>;
  list<T>(key: InstructionKind | "scenarios"): T[];
  patchInstruction(kind: InstructionKind, index: number, patch: Partial<InstructionSet>): void;
  addInstruction(kind: InstructionKind): void;
  patchScenario(index: number, patch: Partial<UniverseScenario>): void;
  addScenario(): void;
  openGuidedScenario(): void;
  openGuidedGreetings(index: number): void;
  rowCollapsed(kind: CollapseKind, index: number): boolean;
  toggleRow(kind: CollapseKind, index: number): void;
  allRowsCollapsed(kind: CollapseKind, count: number): boolean;
  setAllRows(kind: CollapseKind, count: number, collapsed: boolean): void;
  removeAt(key: CollapseKind, index: number): void;
  moveAt(key: CollapseKind, index: number, delta: number): void;
}

export function renderInstructionSection(
  host: UniverseRulesHost,
  kind: InstructionKind,
  label: string,
) {
  const items = host.list<InstructionSet>(kind);
  const allCollapsed = host.allRowsCollapsed(kind, items.length);
  return html`
    <div class="block">
      <div class="block-head">
        <h4>${label}</h4>
        <span class="spacer"></span>
        ${items.length
          ? html`<button
              type="button"
              class="rule-collapse-all"
              title=${allCollapsed ? "expand every rule" : "collapse every rule to name + note"}
              @click=${() => host.setAllRows(kind, items.length, !allCollapsed)}
            >${allCollapsed ? "expand all" : "collapse all"}</button>`
          : null}
        <button type="button" @click=${() => host.addInstruction(kind)}>+ add</button>
      </div>
      ${items.length === 0 ? html`<span class="hint">none</span>` : null}
      ${items.map((item, index) => {
        const collapsed = host.rowCollapsed(kind, index);
        const required = item.required === true;
        return html`
          <div class="rule ${collapsed ? "collapsed" : ""}">
            <div class="rule-head">
              <button
                type="button"
                class="rule-collapse"
                title=${collapsed ? "show the instruction" : "show name and note only"}
                aria-label=${collapsed ? "expand rule" : "collapse rule"}
                aria-expanded=${collapsed ? "false" : "true"}
                @click=${() => host.toggleRow(kind, index)}
              >${collapsed ? "▸" : "▾"}</button>
              <label class="rule-field rule-name">
                <span>rule name <ui-help
                  label="rule name"
                  text="Stable rule name used by the per-chat toggle list. Names should be unique within the card."
                ></ui-help></span>
                <input
                  placeholder="rule name"
                  .value=${item.name}
                  @input=${(e: Event) =>
                    host.patchInstruction(kind, index, { name: (e.target as HTMLInputElement).value })}
                />
              </label>
              <label class="rule-field rule-note">
                <span>note / summary <ui-help
                  label="note / summary"
                  text="Short description for editors and the chat toggle list. Meta only: never sent to the model."
                ></ui-help></span>
                <input
                  placeholder="what this rule is for (meta only)"
                  .value=${item.note ?? ""}
                  @input=${(e: Event) =>
                    host.patchInstruction(kind, index, { note: (e.target as HTMLInputElement).value })}
                />
              </label>
              <span class="badge rule-scope" title=${scopeSummary(item.scope)}>
                ${scopeSummary(item.scope)}
              </span>
              <div class="rule-switches">
                <button
                  type="button"
                  class="rule-mode ${required ? "on" : ""}"
                  aria-pressed=${required ? "true" : "false"}
                  title=${required
                    ? "Required: always sent, cannot be toggled off per chat. Click to make it a toggled rule."
                    : "Toggled: per-chat switch. Click to make it required (always on)."}
                  @click=${() => host.patchInstruction(kind, index, { required: !required })}
                >${required ? "Required" : "Toggled"}</button>
                <label
                  class="check rule-default"
                  title=${required
                    ? "Required rules are always on; the default toggle only applies to toggled rules."
                    : "Default toggle: start this rule enabled in new chats."}
                >
                  <input
                    type="checkbox"
                    .checked=${item.default_toggle ?? false}
                    ?disabled=${required}
                    @change=${(e: Event) =>
                      host.patchInstruction(kind, index, {
                        default_toggle: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  default toggle
                </label>
              </div>
              <div class="rule-actions">
                <button type="button" title="move up" ?disabled=${index === 0} @click=${() => host.moveAt(kind, index, -1)}>↑</button>
                <button type="button" title="move down" ?disabled=${index === items.length - 1} @click=${() => host.moveAt(kind, index, 1)}>↓</button>
                <button type="button" title="delete" @click=${() => host.removeAt(kind, index)}>×</button>
              </div>
            </div>
            ${collapsed
              ? null
              : html`<instruction-scope
                    .value=${item.scope ?? []}
                    help="Which generation surfaces this rule applies to. All three is the default; Required stays always-on within the selected surfaces."
                    @scope-change=${(e: CustomEvent<string[]>) =>
                      host.patchInstruction(kind, index, { scope: e.detail })}
                  ></instruction-scope>
                <label class="rule-body">instruction <ui-help
                  label="instruction"
                  text="Prompt text injected while this rule is enabled. Macros such as {{user}}, {{self}}, and {{allparty}} expand when the prompt is built."
                ></ui-help>
                  <textarea
                    .value=${item.instructions}
                    @input=${(e: Event) =>
                      host.patchInstruction(kind, index, {
                        instructions: (e.target as HTMLTextAreaElement).value,
                      })}
                  ></textarea>
                </label>`}
          </div>
        `;
      })}
    </div>
  `;
}

export function renderScenarioSection(host: UniverseRulesHost) {
  const items = host.list<UniverseScenario>("scenarios");
  const allCollapsed = host.allRowsCollapsed("scenarios", items.length);
  return html`
    <div class="block">
      <div class="block-head">
        <h4>Scenarios</h4>
        <span class="spacer"></span>
        ${items.length
          ? html`<button
              type="button"
              class="rule-collapse-all"
              title=${allCollapsed ? "expand every scenario" : "collapse every scenario to name + note"}
              @click=${() => host.setAllRows("scenarios", items.length, !allCollapsed)}
            >${allCollapsed ? "expand all" : "collapse all"}</button>`
          : null}
        <button
          type="button"
          title="guided add — draft a scenario from a brief"
          @click=${() => host.openGuidedScenario()}
        >G.Add</button>
        <button type="button" @click=${() => host.addScenario()}>+ add</button>
      </div>
      ${items.length === 0 ? html`<span class="hint">none</span>` : null}
      ${items.map((item, index) => {
        const collapsed = host.rowCollapsed("scenarios", index);
        return html`
          <div class="rule ${collapsed ? "collapsed" : ""}">
            <div class="rule-head">
              <button
                type="button"
                class="rule-collapse"
                title=${collapsed ? "show the scenario" : "show name and note only"}
                aria-label=${collapsed ? "expand scenario" : "collapse scenario"}
                aria-expanded=${collapsed ? "false" : "true"}
                @click=${() => host.toggleRow("scenarios", index)}
              >${collapsed ? "▸" : "▾"}</button>
              <label class="rule-field rule-name">
                <span>scenario name <ui-help
                  label="scenario name"
                  text="Shown in the new-chat picker and Chat Settings. Names identify the scenario on the card."
                ></ui-help></span>
                <input
                  placeholder="scenario name"
                  .value=${item.name}
                  @input=${(e: Event) =>
                    host.patchScenario(index, { name: (e.target as HTMLInputElement).value })}
                />
              </label>
              <label class="rule-field rule-note">
                <span>note (meta only) <ui-help
                  label="note (meta only)"
                  text="Short description for the pickers. Never sent to the model."
                ></ui-help></span>
                <input
                  placeholder="what this scenario is for"
                  .value=${item.note ?? ""}
                  @input=${(e: Event) =>
                    host.patchScenario(index, { note: (e.target as HTMLInputElement).value })}
                />
              </label>
              <span class="badge rule-scope" title=${scopeSummary(item.scope)}>
                ${scopeSummary(item.scope)}
              </span>
              <div class="rule-actions">
                <button type="button" title="move up" ?disabled=${index === 0} @click=${() => host.moveAt("scenarios", index, -1)}>↑</button>
                <button type="button" title="move down" ?disabled=${index === items.length - 1} @click=${() => host.moveAt("scenarios", index, 1)}>↓</button>
                <button type="button" title="remove" @click=${() => host.removeAt("scenarios", index)}>×</button>
              </div>
            </div>
            ${collapsed
              ? null
              : html`<div class="scenario-body">
                  <scenario-fields
                    .value=${item}
                    hide-identity
                    @scenario-change=${(e: CustomEvent<Partial<UniverseScenario>>) =>
                      host.patchScenario(index, e.detail)}
                  ></scenario-fields>
                  <div class="ref-row">
                    <button
                      type="button"
                      title="draft the opening greetings for this scenario"
                      @click=${() => host.openGuidedGreetings(index)}
                    >G.Greetings</button>
                    <span class="hint">${item.first_messages?.length ?? 0} greeting(s)</span>
                  </div>
                </div>`}
          </div>
        `;
      })}
    </div>
  `;
}
