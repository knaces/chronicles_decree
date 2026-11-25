import { LitElement, css, html } from "lit";
import type { TemplateResult } from "lit";
import { sharedStyles } from "./styles";
import type { SelectOptionAction } from "./ui-select-option";
import {
  filterCombobox,
  firstEnabledIndex,
  isComboboxOpenKey,
  lastEnabledIndex,
  measureComboboxMenu,
  moveComboboxActive,
  sameMenuPosition,
  type MenuPosition,
} from "./combobox";
import "./virtual-scroller";
import "./ui-icon";
import "./ui-select-option";

export type { SelectOptionAction };

let selectSeq = 0;

export interface SelectOption {
  key: string | number;
  label: string;
  /** Secondary line under the label (trigger shows only the label). */
  meta?: string;
  /** Extra words the search box matches besides label/meta. */
  keywords?: string[];
  /** Optional fixed-size image shown left of the label. */
  icon?: string;
  iconAlt?: string;
  /** Small right-aligned tag (e.g. a count). */
  badge?: string;
  /** Per-row tooltip (falls back to no tooltip). */
  tooltip?: string;
  /** Per-row actions; their clicks do not select the row. */
  actions?: SelectOptionAction[];
  disabled?: boolean;
}

export interface SelectChangeDetail {
  key: string | number;
  option?: SelectOption;
  /** True when the key came from the editable input, not a catalog option. */
  custom?: boolean;
}

function sameKey(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a) === String(b);
}

/**
 * Reusable dropdown select.
 *
 * Optional: a search box on the first line of the dropdown, lazy virtual
 * scrolling for long lists (`virtual`), a fixed image icon per option, and a
 * trigger-level action button on the right (`action-label`/`action-icon`).
 * Emits `change` (`{ key, option }`) and `select-action` (`{ key }`).
 */
export class UISelect extends LitElement {
  static properties = {
    items: { attribute: false },
    value: { attribute: false },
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
    disabled: { type: Boolean },
    /** Editable input: type an arbitrary value or pick a catalog option. */
    editable: { type: Boolean },
    _open: { state: true },
    _query: { state: true },
    _custom: { state: true },
    _navigated: { state: true },
    _active: { state: true },
    _pos: { state: true },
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

  declare items: SelectOption[];
  declare value: string | number | null;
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
  declare editable: boolean;
  declare _open: boolean;
  declare _query: string;
  declare _custom: string;
  declare _navigated: boolean;
  declare _active: number;
  declare _pos: MenuPosition;

  private readonly listId = `ui-select-list-${++selectSeq}`;

  constructor() {
    super();
    this.items = [];
    this.value = null;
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
    this.editable = false;
    this._open = false;
    this._query = "";
    this._custom = "";
    this._navigated = false;
    this._active = -1;
    this._pos = { left: 0, width: 0, top: null, bottom: null, maxHeight: 300 };
  }

  disconnectedCallback(): void {
    this.detachMenuListeners();
    super.disconnectedCallback();
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (!changed.has("value") && !changed.has("items")) return;
    const selected = this.selectedOption();
    const next = selected
      ? selected.label
      : this.value === null || this.value === undefined
        ? ""
        : String(this.value);
    if (next !== this._custom) this._custom = next;
  }

  protected updated(changed: Map<string, unknown>): void {
    if (!this._open) return;
    if (changed.has("items") || changed.has("value")) this.measure();
    if (changed.has("_query") || changed.has("items")) {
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

  private selectedOption(): SelectOption | null {
    return (this.items ?? []).find((option) => sameKey(option.key, this.value)) ?? null;
  }

  private filtered(): SelectOption[] {
    return filterCombobox(this.items ?? [], this._query, (option) => [
      option.label,
      option.meta,
      ...(option.keywords ?? []),
    ]);
  }

  private measure(): void {
    const control = this.renderRoot.querySelector(".control") as HTMLElement | null;
    if (!control) return;
    const next = measureComboboxMenu(control, {
      desired: this.menuHeight || 300,
      searchable: this.searchable,
      minWidth: this.menuMinWidth,
    });
    if (sameMenuPosition(this._pos, next)) return;
    this._pos = next;
  }

  private async openMenu(preserveQuery = false): Promise<void> {
    if (this._open || this.disabled) return;
    if (!preserveQuery) this._query = "";
    this._navigated = false;
    const options = this.filtered();
    const selected = options.findIndex((option) => sameKey(option.key, this.value));
    this._active = selected >= 0 ? selected : firstEnabledIndex(options);
    this.measure();
    this._open = true;
    document.addEventListener("pointerdown", this.onDocPointerDown, true);
    window.addEventListener("resize", this.onViewportChange);
    window.addEventListener("scroll", this.onViewportChange, true);
    await this.updateComplete;
    if (this.searchable && !this.editable) {
      this.renderRoot.querySelector<HTMLInputElement>("#select-search")?.focus();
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
          .querySelector<HTMLButtonElement>(".trigger, .trigger-input")
          ?.focus();
      });
    }
  }

  private detachMenuListeners(): void {
    document.removeEventListener("pointerdown", this.onDocPointerDown, true);
    window.removeEventListener("resize", this.onViewportChange);
    window.removeEventListener("scroll", this.onViewportChange, true);
  }

  private onDocPointerDown = (event: PointerEvent): void => {
    if (event.composedPath().includes(this)) return;
    this.closeMenu();
  };

  private onViewportChange = (): void => {
    if (this._open) this.measure();
  };

  private choose(option: SelectOption): void {
    if (option.disabled) return;
    this.value = option.key;
    this._custom = option.label;
    this.closeMenu(!this.editable);
    this.dispatchEvent(
      new CustomEvent<SelectChangeDetail>("change", {
        detail: { key: option.key, option },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emitCustom(text: string): void {
    this._custom = text;
    this.dispatchEvent(
      new CustomEvent<SelectChangeDetail>("change", {
        detail: { key: text, custom: true },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private activateAction(event: Event): void {
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent<{ key: string | number | null }>("select-action", {
        detail: { key: this.value },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private activateOptionAction(option: SelectOption, index: number): void {
    const action = option.actions?.[index];
    if (!action || action.disabled) return;
    this.dispatchEvent(
      new CustomEvent<{
        key: string | number;
        option: SelectOption;
        action: SelectOptionAction;
      }>("option-action", {
        detail: { key: option.key, option, action },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private moveActive(delta: number): void {
    const options = this.filtered();
    const index = moveComboboxActive(options, this._active, delta);
    if (index < 0) return;
    this._active = index;
    this._navigated = true;
    if (this.virtual) {
      const scroller = this.renderRoot.querySelector("virtual-scroller") as
        | (HTMLElement & { scrollToIndex?: (index: number) => void })
        | null;
      scroller?.scrollToIndex?.(index);
    }
  }

  private onKeydown(event: KeyboardEvent): void {
    const origin = event.composedPath()[0];
    if (origin instanceof HTMLElement && origin.closest(".action")) return;
    const fromSearch = origin instanceof HTMLInputElement;
    if (!this._open) {
      if (isComboboxOpenKey(event.key)) {
        event.preventDefault();
        void this.openMenu();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closeMenu(!this.editable);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.moveActive(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      this.moveActive(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (this.editable && this._query.trim() && !this._navigated) {
        // The custom value was already emitted on input; Enter just closes.
        this.closeMenu();
        return;
      }
      const options = this.filtered();
      const index = this._active >= 0 ? this._active : firstEnabledIndex(options);
      const option = options[index];
      if (option) this.choose(option);
      return;
    }
    if (event.key === "Tab" && this.editable) {
      this.closeMenu();
      return;
    }
    if (event.key === "Home") {
      if (fromSearch) return;
      event.preventDefault();
      const options = this.filtered();
      this._active = firstEnabledIndex(options);
      this._navigated = true;
      return;
    }
    if (event.key === "End") {
      if (fromSearch) return;
      event.preventDefault();
      this._active = lastEnabledIndex(this.filtered());
      this._navigated = true;
    }
  }

  private onEditableInput(event: Event): void {
    const text = (event.target as HTMLInputElement).value;
    this._custom = text;
    this.emitCustom(text);
    void this.openMenu(true);
    this._query = text;
    this._navigated = false;
    this._active = firstEnabledIndex(this.filtered());
  }

  private onEditableFocus(): void {
    void this.openMenu();
  }

  private onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (next && (this.contains(next) || this.renderRoot.contains(next))) return;
    this.closeMenu();
  }

  private onQueryInput(event: Event): void {
    this._query = (event.target as HTMLInputElement).value;
    this._navigated = false;
    this._active = firstEnabledIndex(this.filtered());
  }

  private renderIcon(option: SelectOption | null) {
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

  private renderOption(option: SelectOption, index: number): TemplateResult {
    const selected = sameKey(option.key, this.value);
    const active = index === this._active;
    // `role`/`aria-selected` stay on the host so the listbox relationship is
    // readable by assistive tech even inside virtual-scroller's shadow root.
    return html`
      <ui-select-option
        class="option"
        role="option"
        id=${`${this.listId}-opt-${index}`}
        aria-selected=${selected ? "true" : "false"}
        data-index=${index}
        style=${this.virtual ? `height:${this.rowHeight}px` : ""}
        .label=${option.label}
        .meta=${option.meta ?? ""}
        .icon=${option.icon ?? ""}
        .iconAlt=${option.iconAlt ?? ""}
        .badge=${option.badge ?? ""}
        .tooltip=${option.tooltip ?? ""}
        .actions=${option.actions ?? []}
        ?selected=${selected}
        ?active=${active}
        ?disabled=${option.disabled}
        @click=${() => this.choose(option)}
        @option-action=${(event: CustomEvent<number>) => {
          event.stopPropagation();
          this.activateOptionAction(option, event.detail);
        }}
      ></ui-select-option>
    `;
  }

  private renderVirtualRow = (option: SelectOption, index: number): TemplateResult =>
    this.renderOption(option, index);

  private keyForOption = (option: SelectOption): string | number => option.key;

  private renderList(options: SelectOption[]): TemplateResult {
    if (options.length === 0) {
      const empty = (this.items ?? []).length > 0 ? this.noResultsText : this.emptyText;
      return html`<div class="empty">${empty}</div>`;
    }
    if (this.virtual) {
      const height = Math.min(options.length * this.rowHeight, this._pos.maxHeight);
      return html`
        <div class="options virtual" style="height:${Math.max(this.rowHeight, height)}px">
          <virtual-scroller
            .items=${options}
            .itemSize=${this.rowHeight}
            .renderItem=${this.renderVirtualRow}
            .itemKey=${this.keyForOption}
          ></virtual-scroller>
        </div>
      `;
    }
    return html`
      <div class="options" style="max-height:${this._pos.maxHeight}px">
        ${options.map((option, index) => this.renderOption(option, index))}
      </div>
    `;
  }

  render() {
    const selected = this.selectedOption();
    const options = this.filtered();
    const hasAction = !!this.actionLabel || !!this.actionIcon;
    return html`
      <div
        class="select"
        @keydown=${this.onKeydown}
        @focusout=${this.onFocusOut}
      >
        <div class="control">
          ${this.editable
            ? html`<input
                class="trigger-input"
                .value=${this._custom}
                placeholder=${this.placeholder}
                role="combobox"
                aria-haspopup="listbox"
                aria-autocomplete="list"
                aria-expanded=${this._open ? "true" : "false"}
                aria-controls=${this.listId}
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
                title=${selected?.label ?? this.placeholder}
                ?disabled=${this.disabled}
                @click=${() => (this._open ? this.closeMenu() : void this.openMenu())}
              >
                ${this.renderIcon(selected)}
                <span class="value ${selected ? "" : "placeholder"}">${selected?.label ?? this.placeholder}</span>
                <ui-icon class="chevron" name="chevron-down" size="13"></ui-icon>
              </button>`}
          ${this.editable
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
                @mousedown=${this.editable
                  ? (event: Event) => event.preventDefault()
                  : () => undefined}
                style="left:${this._pos.left}px;width:${this._pos.width}px;${
                  this._pos.top !== null ? `top:${this._pos.top}px;` : `bottom:${this._pos.bottom}px;`
                }"
              >
                ${this.searchable && !this.editable
                  ? html`<input
                      id="select-search"
                      class="search"
                      placeholder=${this.searchPlaceholder}
                      .value=${this._query}
                      @input=${this.onQueryInput}
                    />`
                  : null}
                ${this.renderList(options)}
              </div>
            `
          : null}
      </div>
    `;
  }
}

customElements.define("ui-select", UISelect);
