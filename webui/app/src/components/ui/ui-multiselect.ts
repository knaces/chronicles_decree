import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import {
  filterCombobox,
  firstEnabledIndex,
  lastEnabledIndex,
  measureComboboxMenu,
  moveComboboxActive,
  sameMenuPosition,
  type MenuPosition,
} from "./combobox";

export interface MultiSelectOption {
  value: string;
  label?: string;
  meta?: string;
}

type RawOption = string | MultiSelectOption;

function normalize(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const value = String(raw).trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function normalizeOptions(list: RawOption[]): RawOption[] {
  const seen = new Set<string>();
  const out: RawOption[] = [];
  for (const raw of list) {
    const value = (typeof raw === "string" ? raw : raw.value).trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (typeof raw === "string") {
      out.push(value);
    } else {
      out.push({
        value,
        label: raw.label?.trim() || undefined,
        meta: raw.meta?.trim() || undefined,
      });
    }
  }
  return out;
}

function optionValue(option: RawOption): string {
  return typeof option === "string" ? option : option.value;
}

function optionLabel(option: RawOption): string {
  return typeof option === "string" ? option : option.label || option.value;
}

function optionMeta(option: RawOption): string {
  return typeof option === "string" ? "" : option.meta || "";
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// Chip-based multi-value input with a suggestion list. Used for tags and
// keyword lists so long values do not turn into comma soup. Accepts string
// options or `{value,label,meta}` options; the emitted values are always the
// option values. Emits `change` with the full value array.
export class UIMultiSelect extends LitElement {
  static properties = {
    values: { attribute: false },
    options: { attribute: false },
    name: { type: String },
    placeholder: { type: String },
    disabled: { type: Boolean },
    allowCreate: { type: Boolean, attribute: "allow-create" },
    _values: { state: true },
    _query: { state: true },
    _open: { state: true },
    _active: { state: true },
    _pos: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        position: relative;
        min-width: 0;
        font: inherit;
      }
      .box {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-1);
        align-items: center;
        min-height: 28px;
        padding: 3px 5px;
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
      .chip span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .chip .meta,
      .option .meta {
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
      .chip button:hover {
        color: var(--danger);
      }
      input {
        flex: 1;
        min-width: 70px;
        padding: 1px 2px;
        border: 0;
        background: transparent;
        color: var(--fg);
        font: inherit;
        outline: none;
      }
      .menu {
        position: fixed;
        z-index: 200;
        overflow: auto;
        padding: 3px;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        box-shadow: 0 8px 20px rgba(0, 0, 0, 0.35);
      }
      .option {
        padding: 3px 6px;
        font-size: var(--font-label);
        border-radius: 3px;
        cursor: pointer;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .option:hover,
      .option.active {
        background: rgba(124, 156, 255, 0.14);
      }
      .empty {
        padding: 4px 6px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
    `,
  ];

  declare values: string[];
  declare options: RawOption[];
  declare name: string;
  declare placeholder: string;
  declare disabled: boolean;
  declare allowCreate: boolean;
  declare _values: string[];
  declare _query: string;
  declare _open: boolean;
  declare _active: number;
  declare _pos: MenuPosition;

  private lastProp: string[] = [];

  /** Current chip values (the `values` property is only the incoming seed). */
  get currentValues(): string[] {
    return [...this._values];
  }

  clear(): void {
    this._values = [];
    this._query = "";
    this.closeMenu();
  }

  constructor() {
    super();
    this.values = [];
    this.options = [];
    this.name = "";
    this.placeholder = "add…";
    this.disabled = false;
    this.allowCreate = true;
    this._values = [];
    this._query = "";
    this._open = false;
    this._active = 0;
    this._pos = { left: 0, width: 0, top: null, bottom: null, maxHeight: 180 };
  }

  disconnectedCallback(): void {
    this.detachMenuListeners();
    super.disconnectedCallback();
  }

  private measure(): void {
    const control = this.renderRoot.querySelector(".box") as HTMLElement | null;
    if (!control) return;
    const next = measureComboboxMenu(control, {
      desired: 180,
      searchable: false,
      minWidth: 0,
    });
    if (sameMenuPosition(this._pos, next)) return;
    this._pos = next;
  }

  private openMenu(): void {
    if (this.disabled) return;
    this.measure();
    this._open = true;
    document.addEventListener("pointerdown", this.onDocPointerDown, true);
    window.addEventListener("resize", this.onViewportChange);
    window.addEventListener("scroll", this.onViewportChange, true);
  }

  private closeMenu(): void {
    this._open = false;
    this.detachMenuListeners();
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

  protected updated(changed: Map<string, unknown>): void {
    if (!this._open) return;
    if (changed.has("options") || changed.has("values")) this.measure();
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (!changed.has("values")) return;
    const next = normalize(this.values ?? []);
    const sameAsLastProp = sameList(next, this.lastProp);
    this.lastProp = next;
    if (!sameAsLastProp && !sameList(next, this._values)) {
      this._values = next;
    }
  }

  private optionsByName(): Map<string, RawOption> {
    const byName = new Map<string, RawOption>();
    for (const option of normalizeOptions(this.options ?? [])) {
      byName.set(optionValue(option).toLowerCase(), option);
    }
    return byName;
  }

  private labelFor(value: string): string {
    const option = this.optionsByName().get(value.toLowerCase());
    return option ? optionLabel(option) : value;
  }

  private metaFor(value: string): string {
    const option = this.optionsByName().get(value.toLowerCase());
    return option ? optionMeta(option) : "";
  }

  private suggestions(): RawOption[] {
    const chosen = new Set(this._values.map((value) => value.toLowerCase()));
    const available = normalizeOptions(this.options ?? []).filter(
      (option) => !chosen.has(optionValue(option).toLowerCase()),
    );
    return filterCombobox(available, this._query, (option) => [
      optionValue(option),
      optionLabel(option),
      optionMeta(option),
    ]).slice(0, 80);
  }

  private emit(): void {
    this.dispatchEvent(
      new CustomEvent<string[]>("change", {
        detail: [...this._values],
        bubbles: true,
        composed: true,
      }),
    );
  }

  private add(raw: string): void {
    if (this.disabled) return;
    const next = normalize([...this._values, ...raw.split(",")]);
    if (!sameList(next, this._values)) {
      this._values = next;
      this.emit();
    }
    this._query = "";
    this._active = 0;
    this.openMenu();
  }

  private removeValue(value: string): void {
    if (this.disabled) return;
    const next = this._values.filter((item) => item !== value);
    this._values = next;
    this.emit();
  }

  private commit(): void {
    const query = this._query.trim();
    if (!query) return;
    if (!this.allowCreate) {
      const match = this.suggestions().find(
        (option) => optionValue(option).toLowerCase() === query.toLowerCase(),
      );
      if (!match) return;
      this.add(optionValue(match));
      return;
    }
    this.add(query);
  }

  private onKey(event: KeyboardEvent): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const list = this.suggestions();
      if (list.length === 0) return;
      event.preventDefault();
      this.openMenu();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      this._active = moveComboboxActive(list, this._active, delta);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      const list = this.suggestions();
      if (list.length === 0) return;
      event.preventDefault();
      this.openMenu();
      this._active =
        event.key === "Home" ? firstEnabledIndex(list) : lastEnabledIndex(list);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const list = this.suggestions();
      const active = list[this._active];
      if (this._open && active) this.add(optionValue(active));
      else this.commit();
      return;
    }
    if (event.key === ",") {
      event.preventDefault();
      this.commit();
      return;
    }
    if (event.key === "Backspace" && !this._query && this._values.length > 0) {
      event.preventDefault();
      this.removeValue(this._values[this._values.length - 1]);
      return;
    }
    if (event.key === "Escape") {
      this.closeMenu();
      this._query = "";
    }
  }

  private onInput(event: Event): void {
    this._query = (event.target as HTMLInputElement).value;
    this._active = firstEnabledIndex(this.suggestions());
    this.openMenu();
  }

  private onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (next && this.contains(next)) return;
    this.closeMenu();
  }

  private focusInput(): void {
    if (this.disabled) return;
    (this.renderRoot.querySelector("input") as HTMLInputElement | null)?.focus();
  }

  render() {
    const suggestions = this.suggestions();
    return html`
      <div
        class="box"
        @click=${this.focusInput}
        @focusout=${this.onFocusOut}
      >
        ${this._values.map((value) => {
          const meta = this.metaFor(value);
          return html`<span class="chip">
            <span title=${value}
              >${this.labelFor(value)}${meta
                ? html`<span class="meta">${meta}</span>`
                : null}</span
            >
            <button
              type="button"
              title=${`remove ${value}`}
              ?disabled=${this.disabled}
              @click=${(e: Event) => {
                e.stopPropagation();
                this.removeValue(value);
              }}
            >×</button>
          </span>`;
        })}
        <input
          .value=${this._query}
          placeholder=${this._values.length === 0 ? this.placeholder : ""}
          ?disabled=${this.disabled}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded=${this._open}
          @input=${this.onInput}
          @keydown=${this.onKey}
          @focus=${() => this.openMenu()}
        />
      </div>
      ${this._open
        ? html`<div
            class="menu"
            role="listbox"
            style="left:${this._pos.left}px;width:${this._pos.width}px;${
              this._pos.top !== null ? `top:${this._pos.top}px;` : `bottom:${this._pos.bottom}px;`
            }max-height:${this._pos.maxHeight}px"
          >
            ${suggestions.length === 0
              ? html`<div class="empty">
                  ${this._query.trim() && this.allowCreate
                    ? "press Enter to add"
                    : "no suggestions"}
                </div>`
              : suggestions.map((option, index) => {
                  const meta = optionMeta(option);
                  return html`<div
                    class="option ${index === this._active ? "active" : ""}"
                    role="option"
                    aria-selected=${index === this._active}
                    @mousedown=${(e: Event) => e.preventDefault()}
                    @click=${() => this.add(optionValue(option))}
                  >
                    ${optionLabel(option)}${meta
                      ? html`<span class="meta">${meta}</span>`
                      : null}
                  </div>`;
                })}
          </div>`
        : null}
    `;
  }
}

customElements.define("ui-multiselect", UIMultiSelect);
