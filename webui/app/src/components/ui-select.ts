import { LitElement, html, css } from "lit";
import type { TemplateResult } from "lit";
import { sharedStyles } from "./styles";
import { matchesSearch } from "../state/search";
import "./virtual-scroller";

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
  disabled?: boolean;
}

export interface SelectChangeDetail {
  key: string | number;
  option: SelectOption;
}

interface MenuPosition {
  left: number;
  width: number;
  top: number | null;
  bottom: number | null;
  maxHeight: number;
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
    actionLabel: { type: String, attribute: "action-label" },
    actionIcon: { type: String, attribute: "action-icon" },
    actionTitle: { type: String, attribute: "action-title" },
    actionDisabled: { type: Boolean, attribute: "action-disabled" },
    emptyText: { type: String, attribute: "empty-text" },
    noResultsText: { type: String, attribute: "no-results-text" },
    disabled: { type: Boolean },
    _open: { state: true },
    _query: { state: true },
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
        gap: 4px;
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
        border-radius: 4px;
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
      .chevron {
        flex: 0 0 auto;
        font-size: 10px;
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
        border-radius: 6px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
        overflow: hidden;
      }
      .search {
        flex: 0 0 auto;
        margin: 6px;
        font-size: 12px;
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
      .option {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        min-width: 0;
        border: 0;
        border-radius: 4px;
        background: transparent;
        padding: 4px 6px;
        text-align: left;
        color: var(--text);
        cursor: pointer;
        font: inherit;
        font-size: 13px;
      }
      .option:hover,
      .option.active {
        background: rgba(124, 156, 255, 0.12);
        border-color: transparent;
      }
      .option.selected {
        color: var(--accent);
      }
      .option:disabled {
        opacity: 0.45;
      }
      .option-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 1px;
      }
      .option-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .option-meta {
        font-size: 11px;
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .badge {
        flex: 0 0 auto;
        font-size: 10px;
        color: var(--muted);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 5px;
        white-space: nowrap;
      }
      .empty {
        padding: 8px;
        color: var(--muted);
        font-size: 12px;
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
  declare actionLabel: string;
  declare actionIcon: string;
  declare actionTitle: string;
  declare actionDisabled: boolean;
  declare emptyText: string;
  declare noResultsText: string;
  declare disabled: boolean;
  declare _open: boolean;
  declare _query: string;
  declare _active: number;
  declare _pos: MenuPosition;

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
    this.actionLabel = "";
    this.actionIcon = "";
    this.actionTitle = "";
    this.actionDisabled = false;
    this.emptyText = "No options";
    this.noResultsText = "No matches";
    this.disabled = false;
    this._open = false;
    this._query = "";
    this._active = -1;
    this._pos = { left: 0, width: 0, top: null, bottom: null, maxHeight: 300 };
  }

  disconnectedCallback(): void {
    this.detachMenuListeners();
    super.disconnectedCallback();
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
    const items = this.items ?? [];
    return items.filter((option) =>
      matchesSearch([option.label, option.meta, ...(option.keywords ?? [])], this._query),
    );
  }

  private firstEnabledIndex(options: SelectOption[]): number {
    return options.findIndex((option) => !option.disabled);
  }

  private measure(): void {
    const control = this.renderRoot.querySelector(".control") as HTMLElement | null;
    if (!control) return;
    const rect = control.getBoundingClientRect();
    const margin = 8;
    const desired = Math.max(120, this.menuHeight || 300);
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUp = spaceBelow < Math.min(desired, 180) && spaceAbove > spaceBelow;
    // Reserve room for the search box so the whole panel stays on screen.
    const chrome = this.searchable ? 38 : 0;
    const available = Math.max(96, openUp ? spaceAbove : spaceBelow);
    const maxHeight = Math.max(60, Math.min(desired, available) - chrome);
    const width = Math.max(160, rect.width || 0);
    const next: MenuPosition = {
      left: Math.max(margin, Math.min(rect.left || 0, window.innerWidth - width - margin)),
      width,
      top: openUp ? null : Math.max(margin, rect.bottom + 2),
      bottom: openUp ? Math.max(margin, window.innerHeight - rect.top + 2) : null,
      maxHeight,
    };
    const current = this._pos;
    if (
      current.left === next.left &&
      current.width === next.width &&
      current.top === next.top &&
      current.bottom === next.bottom &&
      current.maxHeight === next.maxHeight
    ) {
      return;
    }
    this._pos = next;
  }

  private async openMenu(): Promise<void> {
    if (this._open || this.disabled) return;
    this._query = "";
    const options = this.filtered();
    const selected = options.findIndex((option) => sameKey(option.key, this.value));
    this._active = selected >= 0 ? selected : this.firstEnabledIndex(options);
    this.measure();
    this._open = true;
    document.addEventListener("pointerdown", this.onDocPointerDown, true);
    window.addEventListener("resize", this.onViewportChange);
    window.addEventListener("scroll", this.onViewportChange, true);
    await this.updateComplete;
    if (this.searchable) {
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
        this.renderRoot.querySelector<HTMLButtonElement>(".trigger")?.focus();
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
    this.closeMenu(true);
    this.dispatchEvent(
      new CustomEvent<SelectChangeDetail>("change", {
        detail: { key: option.key, option },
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

  private moveActive(delta: number): void {
    const options = this.filtered();
    if (options.length === 0) return;
    let index = this._active;
    for (let step = 0; step < options.length; step++) {
      index = (index + delta + options.length) % options.length;
      if (!options[index]?.disabled) break;
    }
    this._active = index;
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
      if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        void this.openMenu();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closeMenu(true);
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
      const options = this.filtered();
      const index = this._active >= 0 ? this._active : this.firstEnabledIndex(options);
      const option = options[index];
      if (option) this.choose(option);
      return;
    }
    if (event.key === "Home") {
      if (fromSearch) return;
      event.preventDefault();
      const options = this.filtered();
      this._active = this.firstEnabledIndex(options);
      return;
    }
    if (event.key === "End") {
      if (fromSearch) return;
      event.preventDefault();
      const options = this.filtered();
      for (let index = options.length - 1; index >= 0; index--) {
        if (!options[index].disabled) {
          this._active = index;
          break;
        }
      }
    }
  }

  private onQueryInput(event: Event): void {
    this._query = (event.target as HTMLInputElement).value;
    const options = this.filtered();
    this._active = this.firstEnabledIndex(options);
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
    return html`
      <button
        type="button"
        class="option ${selected ? "selected" : ""} ${active ? "active" : ""}"
        role="option"
        aria-selected=${selected ? "true" : "false"}
        data-index=${index}
        style=${this.virtual ? `height:${this.rowHeight}px` : ""}
        ?disabled=${option.disabled}
        @click=${() => this.choose(option)}
      >
        ${this.renderIcon(option)}
        <span class="option-main">
          <span class="option-label">${option.label}</span>
          ${option.meta ? html`<span class="option-meta">${option.meta}</span>` : null}
        </span>
        ${option.badge ? html`<span class="badge">${option.badge}</span>` : null}
      </button>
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
      <div class="select" @keydown=${this.onKeydown}>
        <div class="control">
          <button
            type="button"
            class="trigger"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded=${this._open ? "true" : "false"}
            title=${selected?.label ?? this.placeholder}
            ?disabled=${this.disabled}
            @click=${() => (this._open ? this.closeMenu() : void this.openMenu())}
          >
            ${this.renderIcon(selected)}
            <span class="value ${selected ? "" : "placeholder"}">${selected?.label ?? this.placeholder}</span>
            <span class="chevron">▾</span>
          </button>
          ${hasAction
            ? html`<button
                type="button"
                class="action"
                title=${this.actionTitle || this.actionLabel}
                ?disabled=${this.actionDisabled}
                @click=${this.activateAction}
              >${this.actionIcon || this.actionLabel}</button>`
            : null}
        </div>
        ${this._open
          ? html`
              <div
                class="dropdown"
                role="listbox"
                style="left:${this._pos.left}px;width:${this._pos.width}px;${
                  this._pos.top !== null ? `top:${this._pos.top}px;` : `bottom:${this._pos.bottom}px;`
                }"
              >
                ${this.searchable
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
