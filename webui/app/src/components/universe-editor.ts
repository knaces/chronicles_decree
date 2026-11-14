import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { toast } from "../state/toast";
import { parseJsonArray } from "../state/universe-form";
import type {
  InstructionSet,
  LorebookSpec,
  UniverseCard,
  UniverseScenario,
} from "../api/types";
import "./universe-lorebook-tab";

type EditorMode = "form" | "json";
type EditorTab = "general" | "lorebook";
type InstructionKind = "instructions" | "post_instructions";

function blankInstruction(): InstructionSet {
  return { name: "", note: "", instructions: "", default_toggle: false };
}

function blankScenario(): UniverseScenario {
  return { name: "", note: "", instruction: "", post_instruction: "", first_messages: [] };
}

// Universe card editor: owned draft state and card submission live here;
// the library shell only handles selection and save/copy/delete calls.
export class UniverseEditor extends LitElement {
  static properties = {
    card: { attribute: false },
    existing: { type: Boolean },
    editorKey: { type: String },
    _mode: { state: true },
    _tab: { state: true },
    _draft: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      .editor-form {
        display: grid;
        gap: 10px;
        max-width: 900px;
      }
      .editor-form label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      .editor-form textarea {
        min-height: 3.2em;
      }
      .editor-form textarea.json {
        min-height: 9em;
        font-family: Consolas, "Cascadia Mono", monospace;
        font-size: 12px;
      }
      .meta-row {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
      }
      .modes {
        display: inline-flex;
        width: fit-content;
        border: 1px solid var(--border);
        border-radius: 6px;
        overflow: hidden;
      }
      .modes button {
        border: 0;
        border-radius: 0;
        background: transparent;
        padding: 3px 10px;
      }
      .modes button.active {
        background: var(--accent);
        color: #11151c;
      }
      .tabs {
        display: inline-flex;
        width: fit-content;
        border: 1px solid var(--border);
        border-radius: 6px;
        overflow: hidden;
      }
      .tabs button {
        border: 0;
        border-radius: 0;
        background: transparent;
        padding: 3px 12px;
      }
      .tabs button.active {
        background: var(--accent);
        color: #11151c;
      }
      .block {
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 8px;
        display: grid;
        gap: 6px;
      }
      .block-head {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .block-head h4 {
        margin: 0;
        font-size: 13px;
      }
      .block-head .spacer {
        flex: 1;
      }
      .item {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px;
        display: grid;
        gap: 5px;
        background: var(--bg);
      }
      .item-head {
        display: flex;
        align-items: center;
        gap: 4px;
        font-size: 12px;
        color: var(--muted);
      }
      .item-head strong {
        color: var(--text);
      }
      .item-head .spacer {
        flex: 1;
      }
      .item-head button {
        padding: 0 5px;
        font-size: 11px;
        line-height: 18px;
      }
      .two {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }
      .check {
        display: flex;
        gap: 5px;
        align-items: center;
        font-size: 12px;
      }
      .messages {
        display: grid;
        gap: 4px;
      }
      .message {
        display: flex;
        gap: 4px;
        align-items: flex-start;
      }
      .message textarea {
        flex: 1;
        min-height: 2.8em;
      }
      .message button {
        padding: 0 6px;
      }
      .advanced {
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 6px 8px;
      }
      .advanced summary {
        cursor: pointer;
        font-size: 12px;
        color: var(--muted);
      }
      .actions {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
      @media (max-width: 700px) {
        .meta-row,
        .two {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare existing: boolean;
  declare editorKey: string;
  declare _mode: EditorMode;
  declare _tab: EditorTab;
  declare _draft: UniverseCard | null;

  constructor() {
    super();
    this.card = null;
    this.existing = false;
    this.editorKey = "";
    this._mode = "form";
    this._tab = "general";
    this._draft = null;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    // Selection (not every draft edit) resets the editor surface.
    if (changed.has("editorKey")) {
      this._draft = cloneCard(this.card);
      this._mode = "form";
      this._tab = "general";
    } else if (this._draft === null && this.card) {
      this._draft = cloneCard(this.card);
    }
  }

  private draft(): UniverseCard {
    return (this._draft ?? cloneCard(this.card)) as UniverseCard;
  }

  /** Focuses the name field after the library shell creates a new card. */
  focusName(): void {
    const input = this.renderRoot.querySelector('input[name="name"]') as HTMLInputElement | null;
    input?.focus();
  }

  private edit(patch: Partial<UniverseCard>): void {
    if (!this.card) return;
    this._draft = { ...this.draft(), ...patch };
    this.dispatchEvent(new CustomEvent<UniverseCard>("edit", {
      detail: this._draft,
      bubbles: true,
      composed: true,
    }));
  }

  private field(form: HTMLFormElement, name: string): string {
    return (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "";
  }

  private json(text: string, label: string): unknown {
    if (!text.trim()) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${label}: invalid JSON`);
    }
  }

  private list<T>(key: InstructionKind | "scenarios"): T[] {
    return ((this.draft()[key] as T[] | undefined) ?? []) as T[];
  }

  private setList<T>(key: InstructionKind | "scenarios", list: T[]): void {
    this.edit({ [key]: list } as Partial<UniverseCard>);
  }

  private patchInstruction(kind: InstructionKind, index: number, patch: Partial<InstructionSet>): void {
    const list = [...this.list<InstructionSet>(kind)];
    list[index] = { ...list[index], ...patch };
    this.setList(kind, list);
  }

  private addInstruction(kind: InstructionKind): void {
    this.setList(kind, [...this.list<InstructionSet>(kind), blankInstruction()]);
  }

  private removeAt(key: InstructionKind | "scenarios", index: number): void {
    const list = [...this.list<unknown>(key)];
    list.splice(index, 1);
    this.setList(key, list);
  }

  private moveAt(key: InstructionKind | "scenarios", index: number, delta: number): void {
    const list = [...this.list<unknown>(key)];
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    this.setList(key, list);
  }

  private patchScenario(index: number, patch: Partial<UniverseScenario>): void {
    const list = [...this.list<UniverseScenario>("scenarios")];
    list[index] = { ...list[index], ...patch };
    this.setList("scenarios", list);
  }

  private greeting(index: number, messageIndex: number, value: string): void {
    const list = [...this.list<UniverseScenario>("scenarios")];
    const messages = [...(list[index].first_messages ?? [])];
    messages[messageIndex] = value;
    list[index] = { ...list[index], first_messages: messages };
    this.setList("scenarios", list);
  }

  private addGreeting(index: number): void {
    const list = [...this.list<UniverseScenario>("scenarios")];
    list[index] = { ...list[index], first_messages: [...(list[index].first_messages ?? []), ""] };
    this.setList("scenarios", list);
  }

  private removeGreeting(index: number, messageIndex: number): void {
    const list = [...this.list<UniverseScenario>("scenarios")];
    const messages = [...(list[index].first_messages ?? [])];
    messages.splice(messageIndex, 1);
    list[index] = { ...list[index], first_messages: messages };
    this.setList("scenarios", list);
  }

  private switchTab(tab: EditorTab): void {
    if (this._tab === tab || !this.card) return;
    const extra = this.renderRoot.querySelector('textarea[name="extra"]') as HTMLTextAreaElement | null;
    if (extra) {
      try {
        const parsed = this.json(extra.value, "advanced card JSON");
        if (parsed && typeof parsed === "object") {
          this.edit(parsed as Partial<UniverseCard>);
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err), "error");
        return;
      }
    }
    this._tab = tab;
  }

  private switchMode(mode: EditorMode): void {
    if (mode === this._mode || !this.card) return;
    // Capture the advanced JSON textarea in both directions so unsaved
    // lorebook/regex (and, in JSON mode, promptbook) edits survive.
    let advanced: Partial<UniverseCard> = {};
    const extra = this.renderRoot.querySelector('textarea[name="extra"]') as HTMLTextAreaElement | null;
    if (extra) {
      try {
        const parsed = this.json(extra.value, "advanced card JSON");
        if (parsed && typeof parsed === "object") {
          advanced = parsed as Partial<UniverseCard>;
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err), "error");
        return;
      }
    }
    if (mode === "form") {
      try {
        const instructions = parseJsonArray(
          (this.renderRoot.querySelector('textarea[name="instructions"]') as HTMLTextAreaElement | null)?.value ?? "",
          "instructions JSON",
        ) as InstructionSet[];
        const post = parseJsonArray(
          (this.renderRoot.querySelector('textarea[name="post_instructions"]') as HTMLTextAreaElement | null)?.value ?? "",
          "post instructions JSON",
        ) as InstructionSet[];
        const scenarios = parseJsonArray(
          (this.renderRoot.querySelector('textarea[name="scenarios"]') as HTMLTextAreaElement | null)?.value ?? "",
          "scenarios JSON",
        ) as UniverseScenario[];
        this.edit({
          ...advanced,
          instructions,
          post_instructions: post,
          scenarios,
        });
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err), "error");
        return;
      }
    } else {
      // Form mode keeps promptbook in a plain comma input (not in the
      // advanced JSON), so carry typed refs into the JSON editor.
      const book = this.renderRoot.querySelector('input[name="promptbook"]') as HTMLInputElement | null;
      const promptbook =
        book !== null
          ? book.value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : this.draft().promptbook;
      this.edit({ ...advanced, promptbook });
    }
    this._mode = mode;
  }

  private save(e: Event): void {
    e.preventDefault();
    if (!this.card) return;
    const draft = this.draft();
    const form = e.target as HTMLFormElement;
    try {
      const extraEl = form.elements.namedItem("extra") as HTMLTextAreaElement | null;
      const base = extraEl
        ? ((this.json(extraEl.value, "extra JSON") ?? {}) as UniverseCard)
        : draft;
      const name = this.field(form, "name").trim();
      const value = (field: string, fallback = ""): string => {
        const el = form.elements.namedItem(field) as HTMLInputElement | HTMLTextAreaElement | null;
        return el ? el.value : fallback;
      };
      let instructions: InstructionSet[];
      let post: InstructionSet[];
      let scenarios: UniverseScenario[];
      if (this._mode === "json") {
        instructions = parseJsonArray(this.field(form, "instructions"), "instructions JSON") as InstructionSet[];
        post = parseJsonArray(this.field(form, "post_instructions"), "post instructions JSON") as InstructionSet[];
        scenarios = parseJsonArray(this.field(form, "scenarios"), "scenarios JSON") as UniverseScenario[];
      } else {
        instructions = draft.instructions ?? [];
        post = draft.post_instructions ?? [];
        scenarios = draft.scenarios ?? [];
      }
      const card: UniverseCard = {
        ...base,
        name,
        note: value("note", draft.note),
        created_by: value("created_by", draft.created_by),
        version: value("version", draft.version),
        tags: value("tags")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        instructions,
        post_instructions: post,
        scenarios,
        party_group_response_pre: value("party_group_response_pre", draft.party_group_response_pre),
        party_group_response_post: value("party_group_response_post", draft.party_group_response_post),
        image_style: value("image_style", draft.image_style),
      };
      if (this._mode === "form") {
        const promptEl = form.elements.namedItem("promptbook") as HTMLInputElement | null;
        card.promptbook = promptEl
          ? promptEl.value.split(",").map((s) => s.trim()).filter(Boolean)
          : (draft.promptbook ?? []);
        card.lorebook = draft.lorebook ?? {};
      }
      this.dispatchEvent(new CustomEvent<UniverseCard>("save", {
        detail: card,
        bubbles: true,
        composed: true,
      }));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private renderInstructionSection(kind: InstructionKind, label: string) {
    const items = this.list<InstructionSet>(kind);
    return html`
      <div class="block">
        <div class="block-head">
          <h4>${label}</h4>
          <span class="spacer"></span>
          <button type="button" @click=${() => this.addInstruction(kind)}>+ add</button>
        </div>
        ${items.length === 0 ? html`<span class="hint">none</span>` : null}
        ${items.map(
          (item, index) => html`
            <div class="item">
              <div class="item-head">
                <strong>${item.name || `(unnamed ${label.toLowerCase()})`}</strong>
                <span class="spacer"></span>
                <button type="button" title="move up" ?disabled=${index === 0} @click=${() => this.moveAt(kind, index, -1)}>↑</button>
                <button type="button" title="move down" ?disabled=${index === items.length - 1} @click=${() => this.moveAt(kind, index, 1)}>↓</button>
                <button type="button" title="remove" @click=${() => this.removeAt(kind, index)}>×</button>
              </div>
              <div class="two">
                <label>name
                  <input
                    .value=${item.name}
                    @input=${(e: Event) =>
                      this.patchInstruction(kind, index, { name: (e.target as HTMLInputElement).value })}
                  />
                </label>
                <label>note (meta only)
                  <input
                    .value=${item.note ?? ""}
                    @input=${(e: Event) =>
                      this.patchInstruction(kind, index, { note: (e.target as HTMLInputElement).value })}
                  />
                </label>
              </div>
              <label>instructions
                <textarea
                  .value=${item.instructions}
                  @input=${(e: Event) =>
                    this.patchInstruction(kind, index, { instructions: (e.target as HTMLTextAreaElement).value })}
                ></textarea>
              </label>
              <label class="check">
                <input
                  type="checkbox"
                  .checked=${item.default_toggle ?? false}
                  @change=${(e: Event) =>
                    this.patchInstruction(kind, index, {
                      default_toggle: (e.target as HTMLInputElement).checked,
                    })}
                />
                enabled by default
              </label>
            </div>
          `,
        )}
      </div>
    `;
  }

  private renderScenarioSection() {
    const items = this.list<UniverseScenario>("scenarios");
    return html`
      <div class="block">
        <div class="block-head">
          <h4>Scenarios</h4>
          <span class="spacer"></span>
          <button type="button" @click=${() => this.setList("scenarios", [...items, blankScenario()])}>+ add</button>
        </div>
        ${items.length === 0 ? html`<span class="hint">none</span>` : null}
        ${items.map(
          (item, index) => html`
            <div class="item">
              <div class="item-head">
                <strong>${item.name || "(unnamed scenario)"}</strong>
                <span class="spacer"></span>
                <button type="button" title="move up" ?disabled=${index === 0} @click=${() => this.moveAt("scenarios", index, -1)}>↑</button>
                <button type="button" title="move down" ?disabled=${index === items.length - 1} @click=${() => this.moveAt("scenarios", index, 1)}>↓</button>
                <button type="button" title="remove" @click=${() => this.removeAt("scenarios", index)}>×</button>
              </div>
              <div class="two">
                <label>name
                  <input
                    .value=${item.name}
                    @input=${(e: Event) =>
                      this.patchScenario(index, { name: (e.target as HTMLInputElement).value })}
                  />
                </label>
                <label>note (meta only)
                  <input
                    .value=${item.note ?? ""}
                    @input=${(e: Event) =>
                      this.patchScenario(index, { note: (e.target as HTMLInputElement).value })}
                  />
                </label>
              </div>
              <label>instruction
                <textarea
                  .value=${item.instruction ?? ""}
                  @input=${(e: Event) =>
                    this.patchScenario(index, { instruction: (e.target as HTMLTextAreaElement).value })}
                ></textarea>
              </label>
              <label>post instruction (scenario tail)
                <textarea
                  .value=${item.post_instruction ?? ""}
                  @input=${(e: Event) =>
                    this.patchScenario(index, { post_instruction: (e.target as HTMLTextAreaElement).value })}
                ></textarea>
              </label>
              <div class="messages">
                <span class="hint">first messages (greetings)</span>
                ${(item.first_messages ?? []).map(
                  (message, messageIndex) => html`
                    <div class="message">
                      <textarea
                        .value=${message}
                        placeholder="greeting ${messageIndex + 1}"
                        @input=${(e: Event) =>
                          this.greeting(index, messageIndex, (e.target as HTMLTextAreaElement).value)}
                      ></textarea>
                      <button type="button" title="remove greeting" @click=${() => this.removeGreeting(index, messageIndex)}>×</button>
                    </div>
                  `,
                )}
                <button type="button" @click=${() => this.addGreeting(index)}>+ add greeting</button>
              </div>
            </div>
          `,
        )}
      </div>
    `;
  }

  private renderAdvanced(c: UniverseCard, includePromptbook: boolean, includeLorebook: boolean) {
    const parts = [
      ...(includePromptbook ? ["promptbook"] : []),
      ...(includeLorebook ? ["lorebook"] : []),
      "regex",
    ];
    return html`
      <label class="hint">advanced card JSON (${parts.join(", ")})
        <textarea
          class="json"
          name="extra"
          .value=${JSON.stringify(
            {
              ...(includePromptbook ? { promptbook: c.promptbook } : {}),
              ...(includeLorebook
                ? { lorebook: (c as unknown as Record<string, unknown>).lorebook }
                : {}),
              regex: c.regex,
            },
            null,
            2,
          )}
        ></textarea>
      </label>
    `;
  }

  private renderPartyResponseFields(c: UniverseCard) {
    return html`
      <div class="block">
        <div class="block-head">
          <h4>Party group appends</h4>
          <span class="hint">Added to the defaults.json base group prompt. Individual replies use character-level appends.</span>
        </div>
        <div class="two">
          <label>group pre
            <textarea
              class="json"
              name="party_group_response_pre"
              .value=${c.party_group_response_pre ?? ""}
              @input=${(e: Event) => this.edit({ party_group_response_pre: (e.target as HTMLTextAreaElement).value })}
            ></textarea>
          </label>
          <label>group post
            <textarea
              class="json"
              name="party_group_response_post"
              .value=${c.party_group_response_post ?? ""}
              @input=${(e: Event) => this.edit({ party_group_response_post: (e.target as HTMLTextAreaElement).value })}
            ></textarea>
          </label>
        </div>
      </div>
    `;
  }

  private renderImageStyle(c: UniverseCard) {
    return html`
      <label>image style (bias for image prompt generation)
        <textarea
          name="image_style"
          .value=${c.image_style ?? ""}
          @input=${(e: Event) => this.edit({ image_style: (e.target as HTMLTextAreaElement).value })}
        ></textarea>
      </label>
    `;
  }

  private renderLorebookTab(c: UniverseCard) {
    return html`
      <universe-lorebook-tab
        .entries=${c.lorebook ?? {}}
        .universe=${c.name || "new"}
        @entries-change=${(e: CustomEvent<Record<string, LorebookSpec>>) => this.edit({ lorebook: e.detail })}
      ></universe-lorebook-tab>
    `;
  }

  private renderGeneralMode(c: UniverseCard) {
    return html`
      ${this.renderInstructionSection("instructions", "Instructions")}
      ${this.renderInstructionSection("post_instructions", "Post instructions")}
      ${this.renderPartyResponseFields(c)}
      ${this.renderImageStyle(c)}
      ${this.renderScenarioSection()}
      <label>promptbook refs (comma-separated)
        <input name="promptbook" .value=${(c.promptbook ?? []).join(", ")}
          @input=${(e: Event) => this.edit({
            promptbook: (e.target as HTMLInputElement).value.split(",").map((s) => s.trim()).filter(Boolean),
          })} />
      </label>
      <details class="advanced">
        <summary>Advanced card JSON (regex)</summary>
        ${this.renderAdvanced(c, false, false)}
      </details>
    `;
  }

  private renderFormMode(c: UniverseCard) {
    return html`
      <div class="tabs">
        <button type="button" class=${this._tab === "general" ? "active" : ""}
          @click=${() => this.switchTab("general")}>General</button>
        <button type="button" class=${this._tab === "lorebook" ? "active" : ""}
          @click=${() => this.switchTab("lorebook")}>Lorebook</button>
      </div>
      ${this._tab === "lorebook" ? this.renderLorebookTab(c) : this.renderGeneralMode(c)}
    `;
  }

  private renderJsonMode(c: UniverseCard) {
    return html`
      <label>instructions JSON
        <textarea class="json" name="instructions" .value=${JSON.stringify(c.instructions ?? [], null, 2)}></textarea>
      </label>
      <label>post instructions JSON
        <textarea class="json" name="post_instructions" .value=${JSON.stringify(c.post_instructions ?? [], null, 2)}></textarea>
      </label>
      ${this.renderPartyResponseFields(c)}
      <label>scenarios JSON
        <textarea class="json" name="scenarios" .value=${JSON.stringify(c.scenarios ?? [], null, 2)}></textarea>
      </label>
      ${this.renderImageStyle(c)}
      ${this.renderAdvanced(c, true, true)}
    `;
  }

  render() {
    const c = this._draft ?? this.card;
    if (!c) return html`<div class="hint">Select a universe or create one.</div>`;
    return html`
      <form class="editor-form" @submit=${this.save}>
        <div class="modes">
          <button type="button" class=${this._mode === "form" ? "active" : ""} @click=${() => this.switchMode("form")}>Form</button>
          <button type="button" class=${this._mode === "json" ? "active" : ""} @click=${() => this.switchMode("json")}>JSON</button>
        </div>

        <div class="meta-row">
          <label>name <input name="name" .value=${c.name ?? ""} ?disabled=${this.existing} required /></label>
          <label>created_by <input name="created_by" .value=${c.created_by ?? ""} /></label>
          <label>version <input name="version" .value=${c.version ?? ""} /></label>
        </div>
        <label>note <input name="note" .value=${c.note ?? ""} /></label>
        <label>tags (comma) <input name="tags" .value=${(c.tags ?? []).join(", ")} /></label>

        ${this._mode === "form" ? this.renderFormMode(c) : this.renderJsonMode(c)}

        <div class="actions">
          <button type="submit">${this.existing ? "save universe" : "create universe"}</button>
        </div>
      </form>
    `;
  }
}

customElements.define("universe-editor", UniverseEditor);

function cloneCard(card: UniverseCard | null): UniverseCard | null {
  if (!card) return null;
  return {
    ...card,
    tags: [...(card.tags ?? [])],
    instructions: (card.instructions ?? []).map((i) => ({ ...i })),
    post_instructions: (card.post_instructions ?? []).map((i) => ({ ...i })),
    scenarios: (card.scenarios ?? []).map((s) => ({
      ...s,
      first_messages: [...(s.first_messages ?? [])],
    })),
    promptbook: [...(card.promptbook ?? [])],
    regex: [...(card.regex ?? [])],
    lorebook: { ...(card.lorebook ?? {}) },
  };
}
