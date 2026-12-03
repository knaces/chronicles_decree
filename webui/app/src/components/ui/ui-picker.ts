import { LitElement, css, html } from "lit";
import type { TemplateResult } from "lit";
import { sharedStyles } from "./styles";
import type { PickerOptionAction } from "./ui-picker-option";
import {
  firstEnabledIndex,
  moveComboboxActive,
  sameMenuPosition,
  type MenuPosition,
} from "./ui-combobox";
import { handlePickerKeydown } from "./ui-picker-keys";
import type { PickerKeyContext } from "./ui-picker-keys";
import { measurePickerMenu, renderPickerList } from "./ui-picker-menu";
import type { PickerMenuContext } from "./ui-picker-menu";
import {
  normalizePickerKeys,
  pickerAllItems,
  pickerCustomLabel,
  pickerFilteredOptions,
  pickerSelectedOption,
  pickerSuggestions,
  samePickerKey,
  samePickerKeyList,
  splitPickerText,
  syncPickerValues,
} from "./ui-picker-state";
import type {
  PickerChangeDetail,
  PickerItem,
  PickerKey,
  PickerOption,
} from "./ui-picker-state";
import "./ui-icon";

export type {
  PickerChangeDetail,
  PickerItem,
  PickerKey,
  PickerOption,
} from "./ui-picker-state";
export type { PickerOptionAction };

let pickerSeq = 0;

/**
 * One picker for single choice, editable single choice, multiple chips, and
 * free tags. Reuses `ui-combobox.ts` for filtering and menu geometry.
 *
 * Modes (`multiple`/`create`):
 * - single: choose one catalog option.
 * - single + create: editable trigger; typed values emit on input.
 * - multiple: choose chips from the catalog only.
 * - multiple + create: free tag/keyword input.
 *
 * Emits `change` (`{ key, option, custom? }`) in single mode and the full
 * `PickerKey[]` in multiple mode. Also emits `select-action` (`{ key }`) in
 * single mode and `option-action` (`{ key, option, action }`) in both.
 */
export class UIPicker extends LitElement {
  static properties = {
    items: { attribute: false },
    value: { attribute: false },
    values: { attribute: false },
    multiple: { type: Boolean },
    create: { type: Boolean },
    name: { type: String, reflect: true },
    placeholder: { type: String },
    searchable: { type: Boolean },
    searchPlaceholder: { type: String, attribute: "search-placeholder" },
    virtual: { type: Boolean },
    rowHeight: { type: Number, attribute: "row-height" },
    menuHeight: { type: Number, attribute: "menu-height" },
    menuMinWidth: { type: Number, attribute: "menu-min-width" },
    actionLabel: { type: String, attribute: "action-label" },
    actionIcon: { type: String, attribute: "action-icon" },
    actionTitle: { type: String, attribute: "action-title" },
    actionDisabled: { type: Boolean, attribute: "action-disabled" },
    emptyText: { type: String, attribute: "empty-text" },
    noResultsText: { type: String, attribute: "no-results-text" },
    disabled: { type: Boolean, reflect: true },
    _open: { state: true },
    _query: { state: true },
    _custom: { state: true },
    _navigated: { state: true },
    _active: { state: true },
    _pos: { state: true },
    _values: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        position: relative;
        width: 100%;
        min-width: 0;
        font: inherit;
      }
      .select {
        width: 100%;
        min-width: 0;
      }
      .control {
        display: flex;
        align-items: stretch;
        gap: var(--space-1);
        width: 100%;
        min-width: 0;
      }
      .trigger {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
        text-align: left;
        line-height: 18px;
      }
      .trigger:disabled {
        cursor: default;
      }
      .icon {
        flex: 0 0 auto;
        width: 20px;
        height: 20px;
        border-radius: var(--radius-sm);
        object-fit: cover;
        background: var(--bg);
      }
      .value {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .value.placeholder {
        color: var(--muted);
      }
      .trigger-input {
        flex: 1;
        min-width: 0;
        padding: 4px 8px;
        line-height: 18px;
      }
      .chevron-button {
        flex: 0 0 auto;
        padding: 3px 6px;
        line-height: 16px;
        color: var(--muted);
        background: transparent;
        border-color: transparent;
      }
      .chevron-button:hover:not(:disabled) {
        color: var(--accent);
      }
      .chevron {
        flex: 0 0 auto;
        color: var(--muted);
      }
      .action {
        flex: 0 0 auto;
        padding: 4px 8px;
        line-height: 18px;
      }
      .box {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-1);
        align-items: center;
        width: 100%;
        min-width: 0;
        min-height: 28px;
        padding: 3px 5px;
        box-sizing: border-box;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        cursor: text;
      }
      :host([disabled]) .box {
        opacity: 0.55;
        cursor: default;
      }
      .box:focus-within {
        border-color: var(--accent);
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        max-width: 100%;
        padding: 0 3px 0 6px;
        line-height: 18px;
        font-size: var(--font-hint);
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        background: var(--panel);
      }
      .chip > span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .chip .meta {
        margin-left: 3px;
        opacity: 0.65;
        font-size: calc(var(--font-hint) - 1px);
      }
      .chip button {
        padding: 0 3px;
        line-height: 14px;
        font-size: var(--font-hint);
        border: 0;
        background: transparent;
        color: var(--muted);
      }
      .chip button:hover:not(:disabled) {
        color: var(--danger);
      }
      .chip-input {
        flex: 1;
        min-width: 70px;
        padding: 1px 2px;
        border: 0;
        background: transparent;
        color: var(--fg);
        font: inherit;
        outline: none;
      }
      .dropdown {
        position: fixed;
        z-index: 200;
        display: flex;
        flex-direction: column;
        min-width: 0;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
        overflow: hidden;
      }
      .search {
        flex: 0 0 auto;
        margin: 6px;
        padding: 4px 7px;
        min-width: 0;
        font-size: var(--font-label);
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 5px;
      }
      .search:focus {
        outline: none;
        border-color: var(--accent);
      }
      .options {
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 3px;
      }
      .options.virtual {
        overflow: hidden;
        padding: 0;
      }
      .empty {
        padding: var(--space-2);
        color: var(--muted);
        font-size: var(--font-label);
      }
    `,
  ];

  declare items: PickerItem[];
  declare value: PickerKey | null;
  declare values: PickerKey[];
  declare multiple: boolean;
  declare create: boolean;
  declare name: string;
  declare placeholder: string;
  declare searchable: boolean;
  declare searchPlaceholder: string;
  declare virtual: boolean;
  declare rowHeight: number;
  declare menuHeight: number;
  declare menuMinWidth: number;
  declare actionLabel: string;
  declare actionIcon: string;
  declare actionTitle: string;
  declare actionDisabled: boolean;
  declare emptyText: string;
  declare noResultsText: string;
  declare disabled: boolean;
  declare _open: boolean;
  declare _query: string;
  declare _custom: string;
  declare _navigated: boolean;
  declare _active: number;
  declare _pos: MenuPosition;
  declare _values: PickerKey[];

  private readonly listId = `ui-picker-list-${++pickerSeq}`;
  private lastProp: PickerKey[] = [];
  /** A pointer press that started inside the picker; focus may move to body. */
  private pointerDownInside = false;

  constructor() {
    super();
    this.items = [];
    this.value = null;
    this.values = [];
    this.multiple = false;
    this.create = false;
    this.name = "";
    this.placeholder = "select…";
    this.searchable = false;
    this.searchPlaceholder = "search…";
    this.virtual = false;
    this.rowHeight = 30;
    this.menuHeight = 300;
    this.menuMinWidth = 0;
    this.actionLabel = "";
    this.actionIcon = "";
    this.actionTitle = "";
    this.actionDisabled = false;
    this.emptyText = "No options";
    this.noResultsText = "No matches";
    this.disabled = false;
    this._open = false;
    this._query = "";
    this._custom = "";
    this._navigated = false;
    this._active = -1;
    this._pos = { left: 0, width: 0, top: null, bottom: null, maxHeight: 300 };
    this._values = [];
  }

  disconnectedCallback(): void {
    this.detachMenuListeners();
    super.disconnectedCallback();
  }

  /** Current chip values (the `values` property is only the incoming seed). */
  get currentValues(): PickerKey[] {
    return [...this._values];
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (this.multiple) {
      if (!changed.has("values")) return;
      const next = syncPickerValues(this.values ?? [], this.lastProp, this._values);
      this.lastProp = next.lastProp;
      if (next.changed) this._values = next.values;
      return;
    }
    if (!changed.has("value") && !changed.has("items")) return;
    const next = pickerCustomLabel(this.allItems(), this.value);
    if (next !== this._custom) this._custom = next;
  }

  protected updated(changed: Map<string, unknown>): void {
    if (!this._open) return;
    if (changed.has("items") || changed.has("value") || changed.has("values")) {
      this.measure();
    }
    if (!this.multiple && (changed.has("_query") || changed.has("items"))) {
      void this.updateComplete.then(() => {
        const scroller = this.renderRoot.querySelector("virtual-scroller") as
          | (HTMLElement & { scrollToIndex?: (index: number) => void })
          | null;
        scroller?.scrollToIndex?.(0);
      });
    }
  }

  /** Opens the dropdown (used by parents that want an explicit affordance). */
  async open(): Promise<void> {
    await this.openMenu();
  }

  /** Closes the dropdown without selecting. */
  close(): void {
    this.closeMenu();
  }

  /** Resets live state without dispatching `change`. */
  clear(): void {
    this._query = "";
    this.closeMenu();
    if (this.multiple) {
      this._values = [];
      return;
    }
    this.value = null;
    this._custom = "";
  }

  private allItems(): PickerOption[] {
    return pickerAllItems(this.items, this.multiple);
  }

  private selectedOption(): PickerOption | null {
    return pickerSelectedOption(this.allItems(), this.value);
  }

  private filtered(): PickerOption[] {
    return pickerFilteredOptions(this.allItems(), this._query);
  }

  private suggestions(): PickerOption[] {
    if (!this.multiple) return this.filtered();
    return pickerSuggestions(this.allItems(), this._values, this._query);
  }

  private measure(): void {
    const control = this.renderRoot.querySelector(
      this.multiple ? ".box" : ".control",
    ) as HTMLElement | null;
    if (!control) return;
    const next = measurePickerMenu(control, {
      multiple: this.multiple,
      searchable: this.searchable,
      menuHeight: this.menuHeight,
      menuMinWidth: this.menuMinWidth,
    });
    if (sameMenuPosition(this._pos, next)) return;
    this._pos = next;
  }

  private async openMenu(preserveQuery = false): Promise<void> {
    if (this._open || this.disabled) return;
    if (!preserveQuery) this._query = "";
    this._navigated = false;
    const options = this.multiple ? this.suggestions() : this.filtered();
    if (this.multiple) {
      this._active = firstEnabledIndex(options);
    } else {
      const selected = options.findIndex((option) => samePickerKey(option.key, this.value));
      this._active = selected >= 0 ? selected : firstEnabledIndex(options);
    }
    this.measure();
    this._open = true;
    document.addEventListener("pointerdown", this.onDocPointerDown, true);
    document.addEventListener("pointerup", this.onDocPointerUp, true);
    document.addEventListener("pointercancel", this.onDocPointerUp, true);
    window.addEventListener("resize", this.onViewportChange);
    window.addEventListener("scroll", this.onViewportChange, true);
    await this.updateComplete;
    if (!this.multiple && this.searchable && !this.create) {
      this.renderRoot.querySelector<HTMLInputElement>("#picker-search")?.focus();
    }
  }

  private closeMenu(restoreFocus = false): void {
    if (!this._open) return;
    this._open = false;
    this._query = "";
    this._active = -1;
    this.detachMenuListeners();
    if (restoreFocus) {
      void this.updateComplete.then(() => {
        this.renderRoot
          .querySelector<HTMLInputElement | HTMLButtonElement>(
            this.multiple ? ".chip-input" : ".trigger, .trigger-input",
          )
          ?.focus();
      });
    }
  }

  private detachMenuListeners(): void {
    document.removeEventListener("pointerdown", this.onDocPointerDown, true);
    document.removeEventListener("pointerup", this.onDocPointerUp, true);
    document.removeEventListener("pointercancel", this.onDocPointerUp, true);
    window.removeEventListener("resize", this.onViewportChange);
    window.removeEventListener("scroll", this.onViewportChange, true);
  }

  private onDocPointerDown = (event: PointerEvent): void => {
    this.pointerDownInside = event.composedPath().includes(this);
    if (!this.pointerDownInside) this.closeMenu();
  };

  private onDocPointerUp = (): void => {
    this.pointerDownInside = false;
  };

  private onViewportChange = (): void => {
    if (this._open) this.measure();
  };

  private choose(option: PickerOption): void {
    if (option.disabled) return;
    if (this.multiple) {
      this.addKeys([option.key]);
      return;
    }
    this.value = option.key;
    this._custom = option.label;
    this.closeMenu(!this.create);
    this.dispatchEvent(
      new CustomEvent<PickerChangeDetail>("change", {
        detail: { key: option.key, option },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emitCustom(text: string): void {
    this._custom = text;
    this.dispatchEvent(
      new CustomEvent<PickerChangeDetail>("change", {
        detail: { key: text, custom: true },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emitMulti(): void {
    this.dispatchEvent(
      new CustomEvent<PickerKey[]>("change", {
        detail: [...this._values],
        bubbles: true,
        composed: true,
      }),
    );
  }

  private addKeys(keys: PickerKey[]): void {
    if (this.disabled) return;
    const next = normalizePickerKeys([...this._values, ...keys]);
    if (!samePickerKeyList(next, this._values)) {
      this._values = next;
      this.emitMulti();
    }
    this._query = "";
    this._navigated = false;
    this._active = firstEnabledIndex(this.suggestions());
    if (!this._open) void this.openMenu(true);
  }

  private addText(text: string): void {
    const keys = splitPickerText(text);
    if (keys.length > 0) this.addKeys(keys);
  }

  private removeValue(key: PickerKey): void {
    if (this.disabled) return;
    const next = this._values.filter((item) => !samePickerKey(item, key));
    if (samePickerKeyList(next, this._values)) return;
    this._values = next;
    this.emitMulti();
  }

  private commit(): void {
    const query = this._query.trim();
    if (!query) return;
    const match = this.suggestions().find(
      (option) => String(option.key).toLowerCase() === query.toLowerCase(),
    );
    if (match?.disabled) return;
    if (!this.create) {
      if (!match) return;
      this.choose(match);
      return;
    }
    this.addText(query);
  }

  private activateAction(event: Event): void {
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent<{ key: PickerKey | null }>("select-action", {
        detail: { key: this.value },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private activateOptionAction(option: PickerOption, index: number): void {
    const action = option.actions?.[index];
    if (!action || action.disabled) return;
    this.dispatchEvent(
      new CustomEvent<{
        key: PickerKey;
        option: PickerOption;
        action: PickerOptionAction;
      }>("option-action", {
        detail: { key: option.key, option, action },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private moveActive(delta: number): void {
    const options = this.multiple ? this.suggestions() : this.filtered();
    const index = moveComboboxActive(options, this._active, delta);
    if (index < 0) return;
    this._active = index;
    this._navigated = true;
    if (!this.multiple && this.virtual) {
      const scroller = this.renderRoot.querySelector("virtual-scroller") as
        | (HTMLElement & { scrollToIndex?: (index: number) => void })
        | null;
      scroller?.scrollToIndex?.(index);
    }
  }

  private onKeydown(event: KeyboardEvent): void {
    handlePickerKeydown(event, this.keyContext());
  }

  private keyContext(): PickerKeyContext {
    return {
      multiple: this.multiple,
      create: this.create,
      isOpen: () => this._open,
      query: () => this._query,
      isNavigated: () => this._navigated,
      activeIndex: () => this._active,
      values: () => this._values,
      filteredOptions: () => this.filtered(),
      suggestionOptions: () => this.suggestions(),
      openMenu: (preserveQuery) => {
        void this.openMenu(preserveQuery);
      },
      closeMenu: (restoreFocus) => this.closeMenu(restoreFocus),
      choose: (option) => this.choose(option),
      commit: () => this.commit(),
      removeValue: (key) => this.removeValue(key),
      moveActive: (delta) => this.moveActive(delta),
      setActive: (index) => {
        this._active = index;
      },
      setNavigated: (navigated) => {
        this._navigated = navigated;
      },
      setQuery: (query) => {
        this._query = query;
      },
    };
  }

  private onEditableInput(event: Event): void {
    const text = (event.target as HTMLInputElement).value;
    this.emitCustom(text);
    this._query = text;
    this._navigated = false;
    this._active = firstEnabledIndex(this.filtered());
    void this.openMenu(true);
  }

  private onEditableFocus(): void {
    void this.openMenu();
  }

  private onFocusOut(event: FocusEvent): void {
    // Clicking an option moves focus to the body before the click event lands;
    // closing here would remove the row and the click would never select it.
    if (this.pointerDownInside) return;
    const next = event.relatedTarget as Node | null;
    if (
      next &&
      (this.contains(next) || this.renderRoot.contains(next))
    ) {
      return;
    }
    this.closeMenu();
  }

  private onQueryInput(event: Event): void {
    this._query = (event.target as HTMLInputElement).value;
    this._navigated = false;
    this._active = firstEnabledIndex(this.filtered());
  }

  private onMultiInput(event: Event): void {
    this._query = (event.target as HTMLInputElement).value;
    this._active = firstEnabledIndex(this.suggestions());
    void this.openMenu(true);
  }

  private focusInput(): void {
    if (this.disabled) return;
    (this.renderRoot.querySelector(".chip-input") as HTMLInputElement | null)?.focus();
  }

  private renderIcon(option: PickerOption | null) {
    if (!option?.icon) return null;
    return html`<img
      class="icon"
      src=${option.icon}
      alt=${option.iconAlt ?? ""}
      loading="lazy"
      @error=${(e: Event) => {
        (e.target as HTMLImageElement).style.display = "none";
      }}
    />`;
  }

  private menuContext(): PickerMenuContext {
    return {
      listId: this.listId,
      multiple: this.multiple,
      create: this.create,
      virtual: this.virtual,
      rowHeight: this.rowHeight,
      query: this._query,
      active: this._active,
      selectedKey: this.value,
      totalItems: this.allItems().length,
      emptyText: this.emptyText,
      noResultsText: this.noResultsText,
      maxHeight: this._pos.maxHeight,
      onChoose: (option) => this.choose(option),
      onOptionAction: (option, index) => this.activateOptionAction(option, index),
    };
  }

  private renderSingle(): TemplateResult {
    const selected = this.selectedOption();
    const options = this.filtered();
    const hasAction = Boolean(this.actionLabel) || Boolean(this.actionIcon);
    const activeId =
      this._open && this._active >= 0
        ? `${this.listId}-opt-${this._active}`
        : undefined;
    return html`
      <div
        class="select"
        @keydown=${this.onKeydown}
        @focusout=${this.onFocusOut}
      >
        <div class="control">
          ${this.create
            ? html`<input
                class="trigger-input"
                .value=${this._custom}
                placeholder=${this.placeholder}
                role="combobox"
                aria-haspopup="listbox"
                aria-autocomplete="list"
                aria-expanded=${this._open ? "true" : "false"}
                aria-controls=${this.listId}
                aria-activedescendant=${activeId}
                ?disabled=${this.disabled}
                @input=${this.onEditableInput}
                @focus=${this.onEditableFocus}
              />`
            : html`<button
                type="button"
                class="trigger"
                role="combobox"
                aria-haspopup="listbox"
                aria-expanded=${this._open ? "true" : "false"}
                aria-controls=${this.listId}
                aria-activedescendant=${activeId}
                title=${selected?.label ?? this.placeholder}
                ?disabled=${this.disabled}
                @click=${() => (this._open ? this.closeMenu() : void this.openMenu())}
              >
                ${this.renderIcon(selected)}
                <span class="value ${selected ? "" : "placeholder"}">${selected?.label ?? this.placeholder}</span>
                <ui-icon class="chevron" name="chevron-down" size="13"></ui-icon>
              </button>`}
          ${this.create
            ? html`<button
                type="button"
                class="chevron-button"
                aria-label="Open options"
                @click=${() => (this._open ? this.closeMenu() : void this.openMenu())}
              ><ui-icon name="chevron-down" size="13"></ui-icon></button>`
            : null}
          ${hasAction
            ? html`<button
                type="button"
                class="action"
                title=${this.actionTitle || this.actionLabel}
                ?disabled=${this.actionDisabled}
                @click=${this.activateAction}
              >${this.actionIcon
                ? html`<ui-icon name=${this.actionIcon} size="13" label=${this.actionTitle || this.actionLabel}></ui-icon>`
                : this.actionLabel}</button>`
            : null}
        </div>
        ${this._open
          ? html`
              <div
                id=${this.listId}
                class="dropdown"
                role="listbox"
                @mousedown=${this.create
                  ? (event: Event) => event.preventDefault()
                  : () => undefined}
                style="left:${this._pos.left}px;width:${this._pos.width}px;${
                  this._pos.top !== null ? `top:${this._pos.top}px;` : `bottom:${this._pos.bottom}px;`
                }"
              >
                ${this.searchable && !this.create
                  ? html`<input
                      id="picker-search"
                      class="search"
                      placeholder=${this.searchPlaceholder}
                      .value=${this._query}
                      @input=${this.onQueryInput}
                    />`
                  : null}
                ${renderPickerList(options, this.menuContext())}
              </div>
            `
          : null}
      </div>
    `;
  }

  private renderMultiple(): TemplateResult {
    const suggestions = this.suggestions();
    const activeId = this._open && this._active >= 0
      ? `${this.listId}-opt-${this._active}`
      : undefined;
    return html`
      <div
        class="box"
        @click=${this.focusInput}
        @keydown=${this.onKeydown}
        @focusout=${this.onFocusOut}
      >
        ${this._values.map((key) => {
          const option = this.allItems().find((item) => samePickerKey(item.key, key));
          const label = option?.label ?? String(key);
          const meta = option?.meta ?? "";
          return html`<span class="chip">
            <span title=${String(key)}
              >${label}${meta
                ? html`<span class="meta">${meta}</span>`
                : null}</span
            >
            <button
              type="button"
              aria-label=${`Remove ${label}`}
              title=${`remove ${String(key)}`}
              ?disabled=${this.disabled}
              @click=${(event: Event) => {
                event.stopPropagation();
                this.removeValue(key);
              }}
            >×</button>
          </span>`;
        })}
        <input
          class="chip-input"
          .value=${this._query}
          placeholder=${this._values.length === 0 ? this.placeholder : ""}
          ?disabled=${this.disabled}
          role="combobox"
          aria-haspopup="listbox"
          aria-autocomplete="list"
          aria-expanded=${this._open ? "true" : "false"}
          aria-controls=${this.listId}
          aria-activedescendant=${activeId}
          @input=${this.onMultiInput}
          @focus=${() => void this.openMenu()}
        />
      </div>
      ${this._open
        ? html`
            <div
              id=${this.listId}
              class="dropdown"
              role="listbox"
              aria-multiselectable="true"
              style="left:${this._pos.left}px;width:${this._pos.width}px;${
                this._pos.top !== null ? `top:${this._pos.top}px;` : `bottom:${this._pos.bottom}px;`
              }"
            >
              ${renderPickerList(suggestions, this.menuContext())}
            </div>
          `
        : null}
    `;
  }

  render() {
    return this.multiple ? this.renderMultiple() : this.renderSingle();
  }
}

customElements.define("ui-picker", UIPicker);
