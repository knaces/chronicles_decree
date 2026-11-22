import { LitElement, html, css } from "lit";
import type { TemplateResult } from "lit";
import { matchesSearch } from "../../state/search";
import "./virtual-list";
import "./entity-avatar";
import "./ui-multiselect";
import "./ui-splitter";
import type { MultiSelectOption } from "./ui-multiselect";

// One selectable item in a pick panel. `tags` drive the filter chips,
// `priority` and `values` drive numeric sorts, and `note` renders as a second
// muted line.
export interface PickItem {
  key: string;
  label: string;
  meta?: string;
  note?: string;
  icon?: string;
  iconAlt?: string;
  /** Render the icon as an entity avatar with an initials fallback. */
  avatar?: boolean;
  tags?: string[];
  priority?: number;
  badges?: string[];
  /** Numeric values read by custom sort comparators. */
  values?: Record<string, number>;
  /** Extra searchable text that is not rendered. */
  keywords?: string[];
  /**
   * Leading quick switch (independent of selection). Pick-panel renders it
   * before the label and emits `toggle` with the item key.
   */
  toggle?: { checked: boolean; title?: string; disabled?: boolean };
}

export interface PickSortOption {
  key: string;
  label: string;
  /** Custom comparator; without one the built-in name/priority orders apply. */
  compare?: (a: PickItem, b: PickItem) => number;
}

export interface PickFilterOption {
  key: string;
  label: string;
  count?: number;
  /**
   * Filters sharing a group are OR'd; every group with an active filter must
   * match (groups are AND'ed). Ungrouped filters share one group.
   */
  group?: string;
}

export const PICK_SORTS: PickSortOption[] = [
  { key: "name-asc", label: "Name A–Z" },
  { key: "name-desc", label: "Name Z–A" },
];

export const PICK_PRIORITY_SORTS: PickSortOption[] = [
  ...PICK_SORTS,
  { key: "priority-asc", label: "Priority ↑" },
  { key: "priority-desc", label: "Priority ↓" },
];

/** Groups the active filter keys; each group is an OR-set. */
function activeGroups(
  activeFilters: Set<string>,
  filters: PickFilterOption[],
): Set<string>[] {
  if (activeFilters.size === 0) return [];
  if (filters.length === 0) return [activeFilters];
  const groups = new Map<string, Set<string>>();
  for (const filter of filters) {
    if (!activeFilters.has(filter.key)) continue;
    const name = filter.group ?? "";
    const group = groups.get(name) ?? new Set<string>();
    group.add(filter.key);
    groups.set(name, group);
  }
  return [...groups.values()];
}

/** Applies search, grouped filter tags, and the chosen sort. */
export function pickVisible(
  items: PickItem[],
  query: string,
  activeFilters: Set<string>,
  sort: string,
  sorts: PickSortOption[] = PICK_SORTS,
  filters: PickFilterOption[] = [],
): PickItem[] {
  const q = query.trim();
  const groups = activeGroups(activeFilters, filters);
  const filtered = items.filter((item) => {
    if (
      !matchesSearch(
        [
          item.label,
          item.meta,
          item.note,
          ...(item.tags ?? []),
          ...(item.keywords ?? []),
        ],
        q,
      )
    ) {
      return false;
    }
    if (groups.length === 0) return true;
    const tags = item.tags ?? [];
    return groups.every((group) => tags.some((tag) => group.has(tag)));
  });
  const priority = (item: PickItem) => item.priority ?? 0;
  const sorted = [...filtered];
  const option = sorts.find((candidate) => candidate.key === sort);
  if (option?.compare) {
    sorted.sort(option.compare);
    return sorted;
  }
  switch (sort) {
    case "name-desc":
      sorted.sort((a, b) => b.label.localeCompare(a.label));
      break;
    case "priority-asc":
      sorted.sort(
        (a, b) => priority(a) - priority(b) || a.label.localeCompare(b.label),
      );
      break;
    case "priority-desc":
      sorted.sort(
        (a, b) => priority(b) - priority(a) || a.label.localeCompare(b.label),
      );
      break;
    case "name-asc":
    default:
      sorted.sort((a, b) => a.label.localeCompare(b.label));
      break;
  }
  return sorted;
}

// Shared selectable panel: search, sort, optional filter chips (or a
// multiselect above `filterThreshold`), a virtual list, and single selection.
// Parents own the selected key and the items; `rowActions` adds per-row buttons
// and `activate` fires on double-click.
export class PickPanel extends LitElement {
  static properties = {
    items: { attribute: false },
    selectedKey: { attribute: false },
    sorts: { attribute: false },
    filters: { attribute: false },
    filterDisplay: { type: String, attribute: "filter-display" },
    filterThreshold: { type: Number, attribute: "filter-threshold" },
    sortKey: { attribute: false },
    activeFilters: { attribute: false },
    resetKey: { attribute: false },
    rowActions: { attribute: false },
    searchPlaceholder: { type: String, attribute: "search-placeholder" },
    emptyText: { type: String, attribute: "empty-text" },
    noResultsText: { type: String, attribute: "no-results-text" },
    rowHeight: { type: Number, attribute: "row-height" },
    resizable: { type: Boolean },
    defaultHeight: { type: Number, attribute: "default-height" },
    minHeight: { type: Number, attribute: "min-height" },
    maxHeight: { type: Number, attribute: "max-height" },
    storageKey: { type: String, attribute: "storage-key" },
    _query: { state: true },
    _sort: { state: true },
    _active: { state: true },
    _height: { state: true },
  };

  static styles = css`
    :host {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      gap: var(--space-1);
      overflow: hidden;
    }
    .tools {
      display: flex;
      gap: var(--space-1);
      align-items: center;
      flex: 0 0 auto;
      padding: 2px;
    }
    .tools input {
      flex: 1;
      min-width: 0;
      font-size: var(--font-label);
    }
    .tools select {
      flex: 0 0 auto;
      font-size: var(--font-hint);
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-1);
      flex: 0 0 auto;
      padding: 0 2px;
    }
    .filter-select {
      flex: 0 0 auto;
      padding: 0 2px;
      font-size: var(--font-hint);
    }
    .chip {
      padding: 0 7px;
      line-height: 18px;
      font-size: calc(var(--font-hint) - 1px);
      border-radius: var(--radius-pill);
      color: var(--muted);
    }
    .chip.on {
      border-color: var(--accent);
      color: var(--accent);
      background: rgba(124, 156, 255, 0.1);
    }
    .chip .count {
      margin-left: 3px;
      opacity: 0.7;
    }
    .empty {
      color: var(--muted);
      font-size: var(--font-hint);
      padding: var(--space-2);
    }
    .icon {
      width: 28px;
      height: 28px;
      border-radius: var(--radius-sm);
      object-fit: cover;
      flex: 0 0 auto;
    }
  `;

  declare items: PickItem[];
  declare selectedKey: string | number | null;
  declare sorts: PickSortOption[];
  declare filters: PickFilterOption[];
  declare filterDisplay: "auto" | "chips" | "multiselect";
  declare filterThreshold: number;
  declare sortKey: string;
  declare activeFilters: string[];
  declare resetKey: string | number | null;
  declare rowActions: ((item: PickItem) => TemplateResult | null) | null;
  declare searchPlaceholder: string;
  declare emptyText: string;
  declare noResultsText: string;
  declare rowHeight: number;
  declare resizable: boolean;
  declare defaultHeight: number;
  declare minHeight: number;
  declare maxHeight: number;
  declare storageKey: string;
  declare _query: string;
  declare _sort: string;
  declare _active: Set<string>;
  declare _height: number;

  private lastVisible = -1;
  private lastTotal = -1;

  constructor() {
    super();
    this.items = [];
    this.selectedKey = null;
    this.sorts = PICK_SORTS;
    this.filters = [];
    this.filterDisplay = "auto";
    this.filterThreshold = 20;
    this.sortKey = "name-asc";
    this.activeFilters = [];
    this.resetKey = null;
    this.rowActions = null;
    this.searchPlaceholder = "search…";
    this.emptyText = "Nothing here.";
    this.noResultsText = "No matches.";
    this.rowHeight = 52;
    this.resizable = false;
    this.defaultHeight = 240;
    this.minHeight = 140;
    this.maxHeight = 640;
    this.storageKey = "";
    this._query = "";
    this._sort = "name-asc";
    this._active = new Set();
    this._height = 240;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (!this.resizable) return;
    this._height = this.defaultHeight;
    if (!this.storageKey) return;
    try {
      const raw = localStorage.getItem(this.storageKey);
      const parsed = raw === null ? NaN : Number(raw);
      if (Number.isFinite(parsed)) this._height = parsed;
    } catch {
      // storage unavailable
    }
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("sortKey") && this.sortKey && this.sortKey !== this._sort) {
      this._sort = this.sortKey;
    }
    if (changed.has("activeFilters")) {
      const next = new Set(this.activeFilters ?? []);
      const same =
        next.size === this._active.size &&
        [...next].every((key) => this._active.has(key));
      if (!same) this._active = next;
    }
    // A new parent list (another book, another chat) starts clean.
    if (changed.has("resetKey")) {
      this._query = "";
      this._active = new Set();
    }
  }

  protected updated(): void {
    if (this.resizable) {
      this.style.height = `${this._height}px`;
      this.style.flex = "0 0 auto";
    }
    const count = this.visible().length;
    if (count === this.lastVisible && this.items.length === this.lastTotal) return;
    this.lastVisible = count;
    this.lastTotal = this.items.length;
    this.dispatchEvent(
      new CustomEvent<{ count: number; total: number }>("visible-change", {
        detail: { count, total: this.items.length },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private visible(): PickItem[] {
    return pickVisible(
      this.items,
      this._query,
      this._active,
      this._sort,
      this.sorts,
      this.filters,
    );
  }

  private choose(key: string): void {
    this.dispatchEvent(
      new CustomEvent<string>("select", {
        detail: key,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private activate(key: string): void {
    this.dispatchEvent(
      new CustomEvent<string>("activate", {
        detail: key,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private setFilters(keys: Iterable<string>): void {
    this._active = new Set(keys);
    this.dispatchEvent(
      new CustomEvent<string[]>("filter-change", {
        detail: [...this._active],
        bubbles: true,
        composed: true,
      }),
    );
  }

  private toggleFilter(key: string): void {
    const next = new Set(this._active);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.setFilters(next);
  }

  /** Arrow/Home/End moves focus across the visible filter chips. */
  private onFilterKeydown(event: KeyboardEvent): void {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const chips = [...this.renderRoot.querySelectorAll<HTMLButtonElement>(".chips .chip")];
    if (chips.length === 0) return;
    const current = chips.findIndex((chip) => chip === this.shadowRoot?.activeElement);
    let next = current;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = chips.length - 1;
    else {
      const delta = event.key === "ArrowRight" ? 1 : -1;
      next = current < 0 ? (delta > 0 ? 0 : chips.length - 1) : (current + delta + chips.length) % chips.length;
    }
    chips[next]?.focus();
    event.preventDefault();
  }

  private usesMultiselectFilters(): boolean {
    if (this.filterDisplay === "multiselect") return true;
    if (this.filterDisplay === "chips") return false;
    return this.filters.length > Math.max(0, this.filterThreshold);
  }

  private filterOptions(): MultiSelectOption[] {
    return this.filters.map((filter) => ({
      value: filter.key,
      label: filter.label,
      meta: filter.count === undefined ? undefined : `(${filter.count})`,
    }));
  }

  private renderRow = (item: PickItem, selectedKey: string | number | null) => html`
    <div
      class="row ${String(selectedKey) === item.key ? "selected" : ""}"
      @click=${() => this.choose(item.key)}
      @dblclick=${() => this.activate(item.key)}
    >
      ${item.toggle
        ? html`<button
            type="button"
            class="row-toggle ${item.toggle.checked ? "on" : ""}"
            role="switch"
            aria-checked=${item.toggle.checked ? "true" : "false"}
            title=${item.toggle.title ?? (item.toggle.checked ? "Enabled" : "Disabled")}
            ?disabled=${item.toggle.disabled}
            @click=${(e: Event) => {
              e.stopPropagation();
              this.dispatchEvent(
                new CustomEvent<string>("toggle", {
                  detail: item.key,
                  bubbles: true,
                  composed: true,
                }),
              );
            }}
          ></button>`
        : null}
      ${item.avatar
        ? html`<entity-avatar
            .src=${item.icon ?? ""}
            .name=${item.label}
            .size=${28}
          ></entity-avatar>`
        : item.icon
          ? html`<img class="icon" src=${item.icon} alt=${item.iconAlt ?? ""} />`
          : null}
      <div class="row-main">
        <span class="row-name">${item.label}</span>
        ${item.meta ? html`<span class="row-meta">${item.meta}</span>` : null}
        ${item.note ? html`<span class="row-note">${item.note}</span>` : null}
      </div>
      ${(item.badges ?? []).map((badge) => html`<span class="badge">${badge}</span>`)}
      ${this.rowActions?.(item)}
    </div>
  `;

  render(): TemplateResult {
    const visible = this.visible();
    return html`
      <div class="tools">
        <input
          type="search"
          placeholder=${this.searchPlaceholder}
          .value=${this._query}
          @input=${(e: Event) => (this._query = (e.target as HTMLInputElement).value)}
        />
        ${this.sorts.length > 1
          ? html`<select
              .value=${this._sort}
              @change=${(e: Event) => (this._sort = (e.target as HTMLSelectElement).value)}
            >
              ${this.sorts.map(
                (sort) => html`<option value=${sort.key}>${sort.label}</option>`,
              )}
            </select>`
          : null}
      </div>
      ${this.filters.length > 0
        ? this.usesMultiselectFilters()
          ? html`<div class="filter-select">
              <ui-multiselect
                .values=${[...this._active]}
                .options=${this.filterOptions()}
                .allowCreate=${false}
                placeholder="filter…"
                @change=${(e: CustomEvent<string[]>) => this.setFilters(e.detail)}
              ></ui-multiselect>
            </div>`
          : html`<div class="chips" @keydown=${this.onFilterKeydown}>
              ${this.filters.map(
                (filter) => html`<button
                  type="button"
                  class="chip ${this._active.has(filter.key) ? "on" : ""}"
                  aria-pressed=${this._active.has(filter.key) ? "true" : "false"}
                  title="filter by ${filter.label}"
                  @click=${() => this.toggleFilter(filter.key)}
                >
                  ${filter.label}${filter.count === undefined
                    ? null
                    : html`<span class="count"> (${filter.count})</span>`}
                </button>`,
              )}
            </div>`
        : null}
      ${this.items.length === 0
        ? html`<div class="empty">${this.emptyText}</div>`
        : visible.length === 0
          ? html`<div class="empty">${this.noResultsText}</div>`
          : html`<virtual-list
              .items=${visible}
              .rowHeight=${this.rowHeight}
              .selectedKey=${this.selectedKey}
              .resetKey=${`${this._query}|${this._sort}|${[...this._active].sort().join(",")}|${visible.length}`}
              .renderItem=${this.renderRow}
            ></virtual-list>`}
      ${this.resizable
        ? html`<ui-splitter
            axis="y"
            .value=${this._height}
            min=${this.minHeight}
            max=${this.maxHeight}
            default-value=${this.defaultHeight}
            storage-key=${this.storageKey}
            label="Resize the list"
            @resize=${(e: CustomEvent<number>) => (this._height = e.detail)}
          ></ui-splitter>`
        : null}
    `;
  }
}

customElements.define("pick-panel", PickPanel);
