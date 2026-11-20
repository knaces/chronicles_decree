import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "./styles";
import { toast } from "../state/toast";
import { api } from "../api/client";
import { parseJsonArray } from "../state/universe-form";
import { displayName } from "../api/naming";
import type {
  Character,
  ImageAsset,
  InstructionSet,
  LorebookSpec,
  UniverseCard,
  UniverseCharacterCard,
  UniverseScenario,
} from "../api/types";
import { formList, formValue } from "../state/forms";
import { universeImageURL } from "../state/entity-images";
import type { GalleryOps } from "./image-gallery";
import { confirmAction } from "./prompt-dialog";
import "./universe-lorebook-tab";
import "./image-gallery";
import "./character-editor";
import "./ui-tabs";
import "./ui-multiselect";
import "./ui-help";

type EditorMode = "form" | "json";
type EditorTab = "general" | "lorebook" | "images" | "characters";
type InstructionKind = "instructions" | "post_instructions";
/** Sections whose cards collapse to a header row (one index-keyed map). */
type CollapseKind = InstructionKind | "scenarios";

function blankInstruction(): InstructionSet {
  return { name: "", note: "", instructions: "", default_toggle: false, required: false };
}

function blankScenario(): UniverseScenario {
  return { name: "", note: "", instruction: "", post_instruction: "", first_messages: [] };
}

/** Auto-grow cap for an instruction textarea (px); beyond it the body scrolls. */
export const RULE_TEXT_MAX_PX = 320;

/**
 * Height for one auto-grown rule textarea. `scrollHeight` omits the 1px borders
 * of a border-box textarea, so add them back; a non-measurable value keeps the
 * CSS default height.
 */
export function ruleTextHeight(
  scrollHeight: number,
  max = RULE_TEXT_MAX_PX,
): { height: number; scroll: boolean } {
  if (!Number.isFinite(scrollHeight) || scrollHeight <= 0) return { height: 0, scroll: false };
  const wanted = scrollHeight + 2;
  return { height: Math.min(wanted, max), scroll: wanted > max };
}

function growRuleTextarea(area: HTMLTextAreaElement): void {
  area.style.height = "auto";
  const size = ruleTextHeight(area.scrollHeight);
  if (!size.height) return;
  area.style.height = `${size.height}px`;
  area.style.overflowY = size.scroll ? "auto" : "hidden";
}

/**
 * Folder card -> sheet-shaped draft for <character-editor>. The editor works
 * on the global sheet shape; a card has no database id or gallery, so those
 * stay empty and the Images section is hidden.
 */
export function cardToEditorSheet(card: UniverseCharacterCard): Character {
  return {
    id: 0,
    name: card.name,
    note: card.note ?? "",
    created_by: card.created_by ?? "",
    version: card.version ?? "",
    tags: [...(card.tags ?? [])],
    persona: card.persona === true,
    personality: card.personality ?? "",
    example: card.example ?? "",
    description: card.description ?? { content: "" },
    notes: card.notes ?? { content: "" },
    entries: { ...(card.entries ?? {}) },
    config: { ...(card.config ?? {}) },
  };
}

/**
 * Sheet payload -> card body. Server-owned fields (key, identity code,
 * images, source) are dropped; the universe folder owns them.
 */
export function editorSheetToCard(
  sheet: Partial<Character> & { name: string },
): UniverseCharacterCard {
  return {
    key: "",
    name: sheet.name.trim(),
    note: sheet.note ?? "",
    created_by: sheet.created_by ?? "",
    version: sheet.version ?? "",
    tags: [...(sheet.tags ?? [])],
    persona: sheet.persona === true,
    personality: sheet.personality ?? "",
    example: sheet.example ?? "",
    description: sheet.description ?? { content: "" },
    notes: sheet.notes ?? { content: "" },
    entries: { ...(sheet.entries ?? {}) },
    config: { ...(sheet.config ?? {}) },
  };
}

// Universe card editor: owned draft state and card submission live here;
// the library shell only handles selection and save/copy/delete calls.
export class UniverseEditor extends LitElement {
  static properties = {
    card: { attribute: false },
    existing: { type: Boolean },
    imagesEditable: { type: Boolean },
    /** Private universes author character cards; templates are read-only. */
    charactersEditable: { type: Boolean },
    editorKey: { type: String },
    tagOptions: { attribute: false },
    _mode: { state: true },
    _tab: { state: true },
    _draft: { state: true },
    _collapsedRows: { state: true },
    _charKey: { state: true },
    _charEpoch: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      .editor-form {
        display: grid;
        gap: 10px;
        width: 100%;
        min-width: 0;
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
      .rule {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
        background: var(--bg);
        display: grid;
        gap: 8px;
        min-width: 0;
      }
      .rule-head {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 6px;
        min-width: 0;
      }
      .rule-collapse {
        flex: 0 0 auto;
        padding: 0 6px;
        line-height: 22px;
        align-self: flex-end;
      }
      .rule-head .rule-field {
        display: grid;
        gap: 1px;
        min-width: 0;
        font-size: 10px;
        color: var(--muted);
      }
      .rule-head .rule-field input {
        min-width: 0;
        font-size: 12px;
      }
      .rule-name {
        flex: 0 1 200px;
        min-width: 130px;
      }
      .rule-note {
        flex: 1 1 260px;
        min-width: 160px;
      }
      .rule-switches {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        align-self: flex-end;
      }
      .rule-mode {
        flex: 0 0 auto;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 1px 10px;
        font-size: 11px;
        line-height: 20px;
        background: var(--panel);
        color: var(--muted);
        cursor: pointer;
      }
      .rule-mode.on {
        color: var(--accent);
        border-color: var(--accent);
        background: var(--accent-soft);
      }
      .rule-head .rule-default {
        display: flex;
        align-items: center;
        gap: 5px;
        white-space: nowrap;
        font-size: 11px;
        color: var(--muted);
      }
      .rule-actions {
        display: flex;
        gap: 2px;
        align-items: center;
        align-self: flex-end;
      }
      .rule-actions button {
        padding: 0 6px;
        line-height: 20px;
      }
      .rule-body {
        min-width: 0;
      }
      .editor-form .rule-body textarea {
        min-height: 2.8em;
        resize: none;
        overflow-y: hidden;
      }
      .scenario-body {
        display: grid;
        gap: 6px;
        min-width: 0;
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
      .content-block {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
        display: grid;
        gap: 6px;
        min-width: 0;
      }
      .content-block > summary {
        cursor: pointer;
        font-size: 12px;
      }
      .card-list {
        display: grid;
        gap: 4px;
      }
      .card-row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        padding: 5px 7px;
        border: 1px solid var(--border);
        border-radius: 5px;
        min-width: 0;
      }
      .card-main {
        flex: 1 1 200px;
        min-width: 0;
        display: grid;
        gap: 1px;
      }
      .card-row.selected {
        border-color: var(--accent);
        background: var(--accent-soft);
      }
      .card-actions {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .card-actions button {
        padding: 0 7px;
        line-height: 20px;
        font-size: 11px;
      }
      .card-editor {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
        display: grid;
        gap: 8px;
        min-width: 0;
        background: var(--bg);
      }
      @media (max-width: 700px) {
        .meta-row,
        .two {
          grid-template-columns: 1fr;
        }
        .rule-name,
        .rule-note {
          flex-basis: 100%;
        }
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare existing: boolean;
  declare imagesEditable: boolean;
  declare charactersEditable: boolean;
  declare editorKey: string;
  declare tagOptions: string[];
  declare _mode: EditorMode;
  declare _tab: EditorTab;
  declare _draft: UniverseCard | null;
  /** View-only rule collapse state, keyed `<kind>:<index>`. */
  declare _collapsedRows: Record<string, boolean>;
  /** Selected character card: "" (none), "new", or the card key. */
  declare _charKey: string;
  /** Bumped to reset the embedded sheet editor. */
  declare _charEpoch: number;
  private ruleResize?: ResizeObserver;
  private ruleWidth = 0;

  constructor() {
    super();
    this.card = null;
    this.existing = false;
    this.imagesEditable = false;
    this.charactersEditable = false;
    this.editorKey = "";
    this.tagOptions = [];
    this._mode = "form";
    this._tab = "general";
    this._draft = null;
    this._collapsedRows = {};
    this._charKey = "";
    this._charEpoch = 0;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver !== "undefined") {
      this.ruleResize = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? 0;
        // Width changes re-wrap the instruction text; height-only churn is ours.
        if (Math.abs(width - this.ruleWidth) < 1) return;
        this.ruleWidth = width;
        this.growRuleTextareas();
      });
      this.ruleResize.observe(this);
    }
  }

  disconnectedCallback(): void {
    this.ruleResize?.disconnect();
    this.ruleResize = undefined;
    super.disconnectedCallback();
  }

  protected updated(): void {
    this.growRuleTextareas();
  }

  /** Fits every rendered instruction body to its content (capped). */
  private growRuleTextareas(): void {
    const areas = this.renderRoot.querySelectorAll<HTMLTextAreaElement>(".rule-body textarea");
    for (const area of areas) growRuleTextarea(area);
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    // Selection (not every draft edit) resets the editor surface.
    if (changed.has("editorKey")) {
      this._draft = cloneCard(this.card);
      this._mode = "form";
      this._tab = "general";
      this._charKey = "";
      this._charEpoch += 1;
      // A freshly loaded card opens rules collapsed to their name/note headers.
      this._collapsedRows = this.collapsedDefaults(this.card);
    } else if (this._draft === null && this.card) {
      this._draft = cloneCard(this.card);
    }
  }

  private collapsedDefaults(card: UniverseCard | null): Record<string, boolean> {
    const next: Record<string, boolean> = {};
    for (const kind of ["instructions", "post_instructions"] as InstructionKind[]) {
      const count = card?.[kind]?.length ?? 0;
      for (let index = 0; index < count; index += 1) next[`${kind}:${index}`] = true;
    }
    const scenarios = card?.scenarios?.length ?? 0;
    for (let index = 0; index < scenarios; index += 1) next[`scenarios:${index}`] = true;
    return next;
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
    const items = this.list<InstructionSet>(kind);
    const flags = this.rowCollapseFlags(kind, items.length);
    // A new rule starts expanded even when the card loaded collapsed.
    flags.push(false);
    this.setList(kind, [...items, blankInstruction()]);
    this.setCollapseList(kind, flags);
  }

  private rowCollapseFlags(kind: CollapseKind, count: number): boolean[] {
    const flags: boolean[] = [];
    for (let index = 0; index < count; index += 1) {
      flags.push(this.rowCollapsed(kind, index));
    }
    return flags;
  }

  private setCollapseList(kind: CollapseKind, flags: boolean[]): void {
    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(this._collapsedRows)) {
      if (!key.startsWith(`${kind}:`)) next[key] = value;
    }
    flags.forEach((collapsed, index) => {
      if (collapsed) next[`${kind}:${index}`] = true;
    });
    this._collapsedRows = next;
  }

  private rowCollapsed(kind: CollapseKind, index: number): boolean {
    return this._collapsedRows[`${kind}:${index}`] === true;
  }

  private toggleRow(kind: CollapseKind, index: number): void {
    const key = `${kind}:${index}`;
    this._collapsedRows = { ...this._collapsedRows, [key]: !this._collapsedRows[key] };
  }

  private allRowsCollapsed(kind: CollapseKind, count: number): boolean {
    if (count === 0) return false;
    for (let index = 0; index < count; index += 1) {
      if (!this.rowCollapsed(kind, index)) return false;
    }
    return true;
  }

  private setAllRows(kind: CollapseKind, count: number, collapsed: boolean): void {
    const next = { ...this._collapsedRows };
    for (let index = 0; index < count; index += 1) {
      const key = `${kind}:${index}`;
      if (collapsed) next[key] = true;
      else delete next[key];
    }
    this._collapsedRows = next;
  }

  private removeAt(key: CollapseKind, index: number): void {
    const list = [...this.list<unknown>(key)];
    const flags = this.rowCollapseFlags(key, list.length);
    list.splice(index, 1);
    this.setList(key, list);
    flags.splice(index, 1);
    this.setCollapseList(key, flags);
  }

  private moveAt(key: CollapseKind, index: number, delta: number): void {
    const list = [...this.list<unknown>(key)];
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    const flags = this.rowCollapseFlags(key, list.length);
    [list[index], list[target]] = [list[target], list[index]];
    this.setList(key, list);
    [flags[index], flags[target]] = [flags[target], flags[index]];
    this.setCollapseList(key, flags);
  }

  private addScenario(): void {
    const items = this.list<UniverseScenario>("scenarios");
    const flags = this.rowCollapseFlags("scenarios", items.length);
    flags.push(false);
    this.setList("scenarios", [...items, blankScenario()]);
    this.setCollapseList("scenarios", flags);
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
    this._tab = tab;
  }

  private switchMode(mode: EditorMode): void {
    if (mode === this._mode || !this.card) return;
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
          instructions,
          post_instructions: post,
          scenarios,
        });
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err), "error");
        return;
      }
    }
    this._mode = mode;
  }

  private save(e: Event): void {
    e.preventDefault();
    if (!this.card) return;
    const draft = this.draft();
    const form = e.target as HTMLFormElement;
    try {
      const name = formValue(form, "name").trim();
      const value = (field: string, fallback = ""): string => {
        const el = form.elements.namedItem(field) as HTMLInputElement | HTMLTextAreaElement | null;
        return el ? el.value : fallback;
      };
      let instructions: InstructionSet[];
      let post: InstructionSet[];
      let scenarios: UniverseScenario[];
      if (this._mode === "json") {
        instructions = parseJsonArray(formValue(form, "instructions"), "instructions JSON") as InstructionSet[];
        post = parseJsonArray(formValue(form, "post_instructions"), "post instructions JSON") as InstructionSet[];
        scenarios = parseJsonArray(formValue(form, "scenarios"), "scenarios JSON") as UniverseScenario[];
      } else {
        instructions = draft.instructions ?? [];
        post = draft.post_instructions ?? [];
        scenarios = draft.scenarios ?? [];
      }
      const card: UniverseCard = {
        ...draft,
        name,
        note: value("note", draft.note),
        created_by: value("created_by", draft.created_by),
        version: value("version", draft.version),
        tags: formList(form, "tags"),
        example: value("example", draft.example),
        party_example: value("party_example", draft.party_example),
        instructions,
        post_instructions: post,
        scenarios,
      };
      if (this._mode === "form") {
        card.lorebook = draft.lorebook ?? {};
      }
      for (const [entryName, spec] of Object.entries(card.lorebook ?? {})) {
        if (!spec.description?.trim()) {
          toast(`lorebook entry ${entryName}: description is required`, "error");
          return;
        }
        if (spec.probability !== undefined && (spec.probability < 0 || spec.probability > 100)) {
          toast(`lorebook entry ${entryName}: probability must be 0..100`, "error");
          return;
        }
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
    const allCollapsed = this.allRowsCollapsed(kind, items.length);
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
                @click=${() => this.setAllRows(kind, items.length, !allCollapsed)}
              >${allCollapsed ? "expand all" : "collapse all"}</button>`
            : null}
          <button type="button" @click=${() => this.addInstruction(kind)}>+ add</button>
        </div>
        ${items.length === 0 ? html`<span class="hint">none</span>` : null}
        ${items.map((item, index) => {
          const collapsed = this.rowCollapsed(kind, index);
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
                  @click=${() => this.toggleRow(kind, index)}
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
                      this.patchInstruction(kind, index, { name: (e.target as HTMLInputElement).value })}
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
                      this.patchInstruction(kind, index, { note: (e.target as HTMLInputElement).value })}
                  />
                </label>
                <div class="rule-switches">
                  <button
                    type="button"
                    class="rule-mode ${required ? "on" : ""}"
                    aria-pressed=${required ? "true" : "false"}
                    title=${required
                      ? "Required: always sent, cannot be toggled off per chat. Click to make it a toggled rule."
                      : "Toggled: per-chat switch. Click to make it required (always on)."}
                    @click=${() => this.patchInstruction(kind, index, { required: !required })}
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
                        this.patchInstruction(kind, index, {
                          default_toggle: (e.target as HTMLInputElement).checked,
                        })}
                    />
                    default toggle
                  </label>
                </div>
                <div class="rule-actions">
                  <button type="button" title="move up" ?disabled=${index === 0} @click=${() => this.moveAt(kind, index, -1)}>↑</button>
                  <button type="button" title="move down" ?disabled=${index === items.length - 1} @click=${() => this.moveAt(kind, index, 1)}>↓</button>
                  <button type="button" title="delete" @click=${() => this.removeAt(kind, index)}>×</button>
                </div>
              </div>
              ${collapsed
                ? null
                : html`<label class="rule-body">instruction <ui-help
                    label="instruction"
                    text="Prompt text injected while this rule is enabled. Macros such as {{user}}, {{self}}, and {{allparty}} expand when the prompt is built."
                  ></ui-help>
                    <textarea
                      .value=${item.instructions}
                      @input=${(e: Event) =>
                        this.patchInstruction(kind, index, {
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

  private renderScenarioSection() {
    const items = this.list<UniverseScenario>("scenarios");
    const allCollapsed = this.allRowsCollapsed("scenarios", items.length);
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
                @click=${() => this.setAllRows("scenarios", items.length, !allCollapsed)}
              >${allCollapsed ? "expand all" : "collapse all"}</button>`
            : null}
          <button type="button" @click=${() => this.addScenario()}>+ add</button>
        </div>
        ${items.length === 0 ? html`<span class="hint">none</span>` : null}
        ${items.map((item, index) => {
          const collapsed = this.rowCollapsed("scenarios", index);
          return html`
            <div class="rule ${collapsed ? "collapsed" : ""}">
              <div class="rule-head">
                <button
                  type="button"
                  class="rule-collapse"
                  title=${collapsed ? "show the scenario" : "show name and note only"}
                  aria-label=${collapsed ? "expand scenario" : "collapse scenario"}
                  aria-expanded=${collapsed ? "false" : "true"}
                  @click=${() => this.toggleRow("scenarios", index)}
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
                      this.patchScenario(index, { name: (e.target as HTMLInputElement).value })}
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
                      this.patchScenario(index, { note: (e.target as HTMLInputElement).value })}
                  />
                </label>
                <div class="rule-actions">
                  <button type="button" title="move up" ?disabled=${index === 0} @click=${() => this.moveAt("scenarios", index, -1)}>↑</button>
                  <button type="button" title="move down" ?disabled=${index === items.length - 1} @click=${() => this.moveAt("scenarios", index, 1)}>↓</button>
                  <button type="button" title="remove" @click=${() => this.removeAt("scenarios", index)}>×</button>
                </div>
              </div>
              ${collapsed
                ? null
                : html`<div class="scenario-body">
                    <label>instruction <ui-help
                      label="scenario instruction"
                      text="Placed after the card instructions and promptbook supplements while this scenario is active."
                    ></ui-help>
                      <textarea
                        .value=${item.instruction ?? ""}
                        @input=${(e: Event) =>
                          this.patchScenario(index, { instruction: (e.target as HTMLTextAreaElement).value })}
                      ></textarea>
                    </label>
                    <label>post instruction (scenario tail) <ui-help
                      label="post instruction (scenario tail)"
                      text="Appended near the end of the prompt (volatile block) while this scenario is active — good for tone or ending reminders."
                    ></ui-help>
                      <textarea
                        .value=${item.post_instruction ?? ""}
                        @input=${(e: Event) =>
                          this.patchScenario(index, { post_instruction: (e.target as HTMLTextAreaElement).value })}
                      ></textarea>
                    </label>
                    <label>image style (bias for image prompt generation) <ui-help
                      label="image style"
                      text="Appended to generated image prompts while this scenario is active. Leaves the text prompt untouched."
                    ></ui-help>
                      <textarea
                        .value=${item.image_style ?? ""}
                        @input=${(e: Event) =>
                          this.patchScenario(index, { image_style: (e.target as HTMLTextAreaElement).value })}
                      ></textarea>
                    </label>
                    <div class="messages">
                      <span class="hint">first messages (greetings) <ui-help
                        label="first messages"
                        text="Entry greetings offered as swipeable variants when the chat opens. The selected one commits into history."
                      ></ui-help></span>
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
                  </div>`}
            </div>
          `;
        })}
      </div>
    `;
  }

  private renderLorebookTab(c: UniverseCard) {
    return html`
      <div class="hint">Lorebook edits are stored on the card; save universe applies them.</div>
      <universe-lorebook-tab
        .entries=${c.lorebook ?? {}}
        .universe=${displayName(c.name) || "new"}
        @entries-change=${(e: CustomEvent<Record<string, LorebookSpec>>) => this.edit({ lorebook: e.detail })}
      ></universe-lorebook-tab>
    `;
  }

  private galleryOps(name: string): GalleryOps {
    return {
      upload: async (file, tags, note) =>
        (await api.universes.uploadImage(name, file, tags, note)).images ?? [],
      update: async (file, tags, note) =>
        (await api.universes.updateImage(name, file, tags, note)).images ?? [],
      remove: async (file) => (await api.universes.removeImage(name, file)).images ?? [],
      primary: async (file) => (await api.universes.primaryImage(name, file)).images ?? [],
      generate: async (req) => (await api.universes.generateImage(name, req)).images ?? [],
    };
  }

  private renderGeneralMode(c: UniverseCard) {
    return html`
      <details class="content-block">
        <summary><strong>Examples</strong> <span class="hint">optional card examples; collapsed by default</span></summary>
        <label>example <ui-help
          label="example"
          text="Optional example exchange baked into the static prompt after the card instructions. Leave empty to skip it."
        ></ui-help> <textarea name="example" rows="3" .value=${c.example ?? ""}></textarea></label>
        <label>party example <ui-help
          label="party example"
          text="Shown only to party reaction generations, not to the main scene reply."
        ></ui-help> <textarea name="party_example" rows="3" .value=${c.party_example ?? ""}></textarea></label>
      </details>
      <div class="hint">
        Prompt macros: <code>{{user}}</code>, <code>{{universe}}</code>, <code>{{self}}</code> (this card),
        <code>{{allparty}}</code>, <code>{{allnotuser}}</code>. <code>{{party}}</code> is party-prompt only.
      </div>
      ${this.renderInstructionSection("instructions", "Instructions")}
      ${this.renderInstructionSection("post_instructions", "Post instructions")}
      ${this.renderScenarioSection()}
    `;
  }

  private renderImagesTab(c: UniverseCard) {
    return html`
      <section class="content-block">
        <strong>Images <span class="hint">first = default cover</span></strong>
        <div class="hint">
          Tagged gallery (<code>scene</code>, <code>state:night</code>, <code>expression:angry</code>) stored
          inside the universe folder, so copy and bundles carry it. Bulk import and in-place editing are
          deferred (D-088).
        </div>
        <image-gallery
          .images=${c.images ?? []}
          .ops=${this.existing && this.imagesEditable ? this.galleryOps(c.name) : null}
          .imageUrl=${(file: string) => universeImageURL(c.name, file)}
          disabledHint=${this.existing
            ? "Template universes are read-only; copy the universe to add images."
            : "Save the universe first to add images."}
          @gallery-change=${(e: CustomEvent<ImageAsset[]>) => this.edit({ images: e.detail })}
        ></image-gallery>
      </section>
      <div class="hint">Gallery edits are stored on the card; save universe applies them.</div>
    `;
  }

  private renderCharactersTab(c: UniverseCard) {
    const characters = c.characters ?? [];
    const editable = this.charactersEditable;
    const selected =
      this._charKey && this._charKey !== "new"
        ? characters.find((character) => character.key === this._charKey) ?? null
        : null;
    const editing = this._charKey !== "";
    return html`
      <section class="content-block">
        <div class="block-head">
          <strong>Character cards <span class="hint">${characters.length} in this folder</span></strong>
          <span class="spacer"></span>
          ${editable
            ? html`<button type="button" @click=${this.newCharacterCard}>new card</button>`
            : null}
        </div>
        <div class="hint">
          Cast cards from <code>characters/&lt;key&gt;.json</code> inside the universe folder.
          ${editable
            ? "Editing writes the folder file, so copy, export, and bundles carry the cast. Importing copies a card into your profile library."
            : "Save the universe first to author cards; template universes are read-only (copy one to edit its cast)."}
        </div>
        ${characters.length === 0
          ? html`<div class="muted">No character cards in this universe folder.</div>`
          : html`<div class="card-list">
              ${characters.map(
                (character) => html`<div
                  class="card-row ${this._charKey === character.key ? "selected" : ""}"
                >
                  <div class="card-main">
                    <strong>${displayName(character.name)}</strong>
                    <span class="hint">
                      ${character.key}${character.note ? ` · ${character.note}` : ""}
                    </span>
                  </div>
                  ${character.version
                    ? html`<span class="badge">v${character.version}</span>`
                    : null}
                  ${(character.tags ?? []).map((tag) => html`<span class="badge">${tag}</span>`)}
                  <div class="card-actions">
                    ${editable
                      ? html`<button
                          type="button"
                          title="edit this card file"
                          @click=${() => this.selectCharacterCard(character.key)}
                        >edit</button>`
                      : null}
                    ${this.existing
                      ? html`<button
                          type="button"
                          @click=${() => void this.importCharacter(c, character.key)}
                        >import into library</button>`
                      : null}
                    ${editable
                      ? html`<button
                          type="button"
                          title="duplicate with a fresh identity slot"
                          @click=${() => void this.copyCharacter(character)}
                        >duplicate</button>
                        <button
                          type="button"
                          class="danger"
                          title="remove the card file"
                          @click=${() => void this.deleteCharacter(character)}
                        >delete</button>`
                      : null}
                  </div>
                </div>`,
              )}
            </div>`}
        ${editing
          ? html`<div class="card-editor">
              <div class="block-head">
                <strong>${selected ? "Edit card" : "New card"}</strong>
                <span class="hint">
                  ${selected
                    ? `key ${selected.key} · the key stays stable when the name changes`
                    : "saving allocates the file key and today's identity code"}
                </span>
                <span class="spacer"></span>
                <button type="button" @click=${this.closeCharacterCard}>close</button>
              </div>
              <character-editor
                .character=${selected ? cardToEditorSheet(selected) : null}
                .existing=${selected !== null}
                .hideImages=${true}
                .imagesEditable=${false}
                .title=${selected
                  ? `Card: ${displayName(selected.name)}`
                  : "New character card"}
                .footerHint=${"Duplicating and deleting cards happens in the list above."}
                .tagOptions=${this.tagOptions}
                .editorKey=${`card:${this._charKey}#${this._charEpoch}`}
                @save=${this.saveCharacterCard}
              ></character-editor>
            </div>`
          : null}
      </section>
    `;
  }

  private newCharacterCard(): void {
    if (!this.charactersEditable) return;
    this._charKey = "new";
    this._charEpoch += 1;
  }

  private selectCharacterCard(key: string): void {
    if (!this.charactersEditable) return;
    this._charKey = key;
    this._charEpoch += 1;
  }

  private closeCharacterCard = (): void => {
    this._charKey = "";
    this._charEpoch += 1;
  };

  /** Writes one card file (create or update) through the universe manager. */
  private async saveCharacterCard(
    e: CustomEvent<Partial<Character> & { name: string }>,
  ): Promise<void> {
    const current = this.card;
    if (!current || !this.charactersEditable) return;
    const body = editorSheetToCard(e.detail);
    if (!body.name) {
      toast("character name is required", "error");
      return;
    }
    try {
      const key = this._charKey;
      const res =
        key && key !== "new"
          ? await api.universes.updateCharacter(current.name, key, body)
          : await api.universes.createCharacter(current.name, body);
      this.applyCharacterWrite(res.universe, res.character.key, true);
      toast(`saved card ${displayName(res.character.name)}`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  /** Duplicates a card under a fresh identity slot and key. */
  private async copyCharacter(character: UniverseCharacterCard): Promise<void> {
    const current = this.card;
    if (!current || !this.charactersEditable) return;
    try {
      const res = await api.universes.copyCharacter(current.name, character.key);
      // Do not steal the selection: an open sheet may hold unsaved edits.
      this.applyCharacterWrite(res.universe, res.character.key, false);
      toast(`duplicated as ${displayName(res.character.name)}`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async deleteCharacter(character: UniverseCharacterCard): Promise<void> {
    const current = this.card;
    if (!current || !this.charactersEditable) return;
    if (
      !(await confirmAction(
        "Delete character card",
        `Delete "${displayName(character.name)}" from this universe folder? The card file is removed; library imports made from it stay.`,
        true,
        "Delete",
      ))
    ) {
      return;
    }
    try {
      await api.universes.removeCharacter(current.name, character.key);
      const remaining = (this.draft().characters ?? []).filter(
        (card) => card.key !== character.key,
      );
      this.edit({ characters: remaining });
      // Only the open card's reset is required; other sheets keep their drafts.
      if (this._charKey === character.key) this.closeCharacterCard();
      toast(`deleted ${displayName(character.name)}`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  /** Keeps the draft, the folder list, and the shell's card in step. */
  private applyCharacterWrite(universe: UniverseCard, key: string, select: boolean): void {
    this.edit({ characters: universe.characters ?? [] });
    if (!select) return;
    this._charKey = key;
    this._charEpoch += 1;
  }

  private async importCharacter(c: UniverseCard, key: string): Promise<void> {
    try {
      await api.characters.import(c.name, key);
      toast(`imported ${key} into the character library`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private renderFormMode(c: UniverseCard) {
    return html`
      <ui-tabs
        .tabs=${[
          { id: "general", label: "General" },
          { id: "lorebook", label: "Lorebook" },
          { id: "images", label: "Images" },
          { id: "characters", label: "Characters" },
        ]}
        .active=${this._tab}
        .panelPrefix=${"universe-panel-"}
        @tab-change=${(e: CustomEvent<string>) => this.switchTab(e.detail as EditorTab)}
      ></ui-tabs>
      ${this._tab === "lorebook"
        ? this.renderLorebookTab(c)
        : this._tab === "images"
          ? this.renderImagesTab(c)
          : this._tab === "characters"
            ? this.renderCharactersTab(c)
            : this.renderGeneralMode(c)}
    `;
  }

  private renderJsonMode(c: UniverseCard) {
    return html`
      <label>instructions JSON <ui-help
        label="instructions JSON"
        text="Raw card array: name, note, instructions, default_toggle, required. The Form tab edits the same data."
      ></ui-help>
        <textarea class="json" name="instructions" .value=${JSON.stringify(c.instructions ?? [], null, 2)}></textarea>
      </label>
      <label>post instructions JSON <ui-help
        label="post instructions JSON"
        text="Raw post-instruction array; it renders in the volatile block near the reply."
      ></ui-help>
        <textarea class="json" name="post_instructions" .value=${JSON.stringify(c.post_instructions ?? [], null, 2)}></textarea>
      </label>
      <label>scenarios JSON <ui-help
        label="scenarios JSON"
        text="Raw scenario array, including first_messages and image_style."
      ></ui-help>
        <textarea class="json" name="scenarios" .value=${JSON.stringify(c.scenarios ?? [], null, 2)}></textarea>
      </label>
    `;
  }

  render() {
    const c = this._draft ?? this.card;
    if (!c) return html`<div class="hint">Select a universe or create one.</div>`;
    return html`
      <form class="editor-form" @submit=${this.save}>
        <ui-tabs
          .tabs=${[
            { id: "form", label: "Form" },
            { id: "json", label: "JSON" },
          ]}
          .active=${this._mode}
          @tab-change=${(e: CustomEvent<string>) => this.switchMode(e.detail as EditorMode)}
        ></ui-tabs>

        <div class="meta-row">
          <label>name <ui-help
            label="name"
            text="Display name shown in the library and pickers. Existing universes keep it (copy to new name to rename); the app's date-code prefix is hidden here."
          ></ui-help><input name="name" .value=${displayName(c.name)} ?disabled=${this.existing} required /></label>
          <label>created_by <ui-help
            label="created_by"
            text="Creator label used when sharing. A same-creator card with a higher version upgrades on import instead of being duplicated."
          ></ui-help><input name="created_by" .value=${c.created_by ?? ""} /></label>
          <label>version <ui-help
            label="version"
            text="Free-form version string compared on import (dotted numbers work best, e.g. 1.2.0)."
          ></ui-help><input name="version" .value=${c.version ?? ""} /></label>
        </div>
        <label>note <ui-help
          label="note"
          text="Short summary for the library and pickers. Meta only: it is never sent to the model."
        ></ui-help><input name="note" .value=${c.note ?? ""} /></label>
        <label>tags <ui-help
          label="tags"
          text="Library filter labels. Tags do not reach the prompt."
        ></ui-help>
          <ui-multiselect
            name="tags"
            .values=${c.tags ?? []}
            .options=${this.tagOptions}
            placeholder="add a tag…"
          ></ui-multiselect>
        </label>

        ${this._mode === "form" ? this.renderFormMode(c) : this.renderJsonMode(c)}

        <div class="actions-bar">
          <button type="submit" class="primary">${this.existing ? "save universe" : "create universe"}</button>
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
    images: (card.images ?? []).map((image) => ({
      ...image,
      tags: [...(image.tags ?? [])],
    })),
    instructions: (card.instructions ?? []).map((i) => ({ ...i })),
    post_instructions: (card.post_instructions ?? []).map((i) => ({ ...i })),
    scenarios: (card.scenarios ?? []).map((s) => ({
      ...s,
      first_messages: [...(s.first_messages ?? [])],
    })),
    lorebook: { ...(card.lorebook ?? {}) },
    characters: (card.characters ?? []).map((character) => ({
      ...character,
      tags: [...(character.tags ?? [])],
      entries: { ...(character.entries ?? {}) },
      description: { ...character.description },
      notes: { ...character.notes },
    })),
  };
}
