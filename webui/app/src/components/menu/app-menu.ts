import { LitElement, html, css, type TemplateResult } from "lit";
import { sharedStyles } from "../styles";
import type { MenuItem, MenuItemAction, MenuPath } from "./types";

const HOVER_OPEN_MS = 80;
const HOVER_CLOSE_MS = 150;

// Data-driven menubar with nested dropdowns (hover + click).
export class AppMenu extends LitElement {
  static properties = {
    items: { attribute: false },
    align: { type: String },
    placement: { type: String },
    label: { type: String },
    compact: { type: Boolean, reflect: true },
    compactLabel: { type: String, attribute: "compact-label" },
    _openPath: { state: true },
    _activeRoot: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        align-items: center;
        min-width: 0;
      }
      .menubar {
        display: flex;
        align-items: center;
        gap: var(--space-1);
        flex-wrap: wrap;
      }
      .root,
      .sub-wrap {
        position: relative;
      }
      .menu-button,
      .item {
        display: flex;
        align-items: center;
        gap: 6px;
        text-align: left;
        white-space: nowrap;
      }
      .menu-button {
        padding: 4px 10px;
      }
      .menu-button.open,
      .item.open {
        border-color: var(--accent);
        color: var(--accent);
      }
      .menu-button:focus-visible,
      .item:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 1px;
      }
      .chevron {
        margin-left: auto;
        font-size: calc(var(--font-hint) - 1px);
        opacity: 0.7;
      }
      .panel {
        position: fixed;
        inset: auto;
        z-index: 200;
        min-width: 190px;
        max-height: calc(100vh - 16px);
        overflow: visible;
        color: var(--text);
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: 6px;
        display: grid;
        gap: 2px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      }
      /* Leaf panels scroll; panels that contain submenus must not clip them. */
      .panel.leaf {
        overflow-y: auto;
        overscroll-behavior: contain;
      }
      .panel.has-children {
        overflow: visible;
        max-height: none;
      }
      .panel .item {
        width: 100%;
        justify-content: flex-start;
        border-color: transparent;
        background: transparent;
      }
      .panel .item:hover,
      .panel .item:focus-visible {
        border-color: var(--accent);
        background: rgba(124, 156, 255, 0.08);
      }
      .panel .item.danger {
        color: var(--danger);
      }
      .panel .item:disabled {
        opacity: 0.45;
      }
      .sep {
        height: 1px;
        background: var(--border);
        margin: 3px 2px;
      }
      .custom {
        padding: 2px 4px;
      }
      .custom-stack {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
        padding: 2px;
      }
      .custom-row {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: var(--font-label);
        color: var(--muted);
        white-space: nowrap;
      }
      .custom-row input[type="range"] {
        width: 90px;
      }
      /* Compact mode: one trigger, one scrollable panel whose sections expand
         inline (accordion) instead of flying out to the side. */
      .panel.compact {
        min-width: 220px;
        max-width: min(340px, calc(100vw - 16px));
        overflow-y: auto;
        overscroll-behavior: contain;
      }
      .acc {
        display: flex;
        flex-direction: column;
      }
      .acc-body {
        display: grid;
        gap: 2px;
        padding-left: 6px;
        margin-left: 6px;
        border-left: 1px solid var(--border);
      }
      .acc-head .chevron {
        transition: transform 0.12s ease;
      }
    `,
  ];

  declare items: MenuItem[];
  declare align: "left" | "right";
  declare placement: "down" | "up";
  declare label: string;
  declare compact: boolean;
  declare compactLabel: string;
  declare _openPath: MenuPath;
  declare _activeRoot: number;
  private openTimer?: ReturnType<typeof setTimeout>;
  private closeTimer?: ReturnType<typeof setTimeout>;
  private typeaheadBuffer = "";
  private typeaheadContainer: Element | null = null;
  private typeaheadTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    super();
    this.items = [];
    this.align = "left";
    this.placement = "down";
    this.label = "Main menu";
    this.compact = false;
    this.compactLabel = "Menu";
    this._openPath = [];
    this._activeRoot = 0;
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("click", this.onDocumentClick);
    document.addEventListener("keydown", this.onDocumentKey);
    window.addEventListener("resize", this.onViewportChange);
    window.addEventListener("scroll", this.onViewportChange, true);
  }

  disconnectedCallback(): void {
    document.removeEventListener("click", this.onDocumentClick);
    document.removeEventListener("keydown", this.onDocumentKey);
    window.removeEventListener("resize", this.onViewportChange);
    window.removeEventListener("scroll", this.onViewportChange, true);
    this.clearTimers();
    super.disconnectedCallback();
  }

  private clearTimers(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.openTimer = undefined;
    this.closeTimer = undefined;
  }

  private onDocumentClick = (e: MouseEvent): void => {
    if (this._openPath.length === 0) return;
    if (!e.composedPath().includes(this)) this.closeAll();
  };

  private onDocumentKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this._openPath.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      this.closeDeepest();
    }
  };

  private onViewportChange = (e: Event): void => {
    if (this._openPath.length === 0) return;
    if (e.type === "scroll" && e.composedPath().includes(this)) return;
    this.closeAll();
  };

  private isOpen(path: MenuPath): boolean {
    if (path.length === 0 || path.length > this._openPath.length) return false;
    return path.every((id, i) => this._openPath[i] === id);
  }

  private open(path: MenuPath): void {
    this._openPath = path;
    this.clearTimers();
    this.requestUpdate();
  }

  private closeAll(restoreFocus = false): void {
    const root = this._openPath[0];
    this._openPath = [];
    this.clearTimers();
    if (restoreFocus && root) {
      requestAnimationFrame(() => this.focusButton([root]));
    }
  }

  private closeDeepest(): void {
    const path = this._openPath;
    if (path.length === 0) return;
    if (path.length === 1) {
      this.closeAll(true);
      return;
    }
    const parent = path.slice(0, -1);
    this._openPath = parent;
    this.clearTimers();
    requestAnimationFrame(() => this.focusButton(parent));
  }

  private toggle(path: MenuPath): void {
    if (this.isOpen(path) && this._openPath.length === path.length) {
      this._openPath = path.slice(0, -1);
      return;
    }
    this.open(path);
  }

  private hoverRoot(id: string): void {
    if (this._openPath.length === 0) return;
    this.clearTimers();
    this.openTimer = setTimeout(() => this.open([id]), HOVER_OPEN_MS);
  }

  private hoverSubmenu(path: MenuPath, parentPath: MenuPath): void {
    if (!this.isOpen(parentPath)) return;
    this.clearTimers();
    this.openTimer = setTimeout(() => this.open(path), HOVER_OPEN_MS);
  }

  private leavePath(path: MenuPath): void {
    if (this._openPath.length < path.length) return;
    if (!this.isOpen(path)) return;
    this.clearTimers();
    this.closeTimer = setTimeout(() => {
      this.closeTimer = undefined;
      const stillOpen = path.every((id, i) => this._openPath[i] === id);
      if (stillOpen && this._openPath.length >= path.length) {
        this._openPath = path.slice(0, -1);
      }
    }, HOVER_CLOSE_MS);
  }

  private select(item: MenuItemAction, path: MenuPath): void {
    if (item.disabled) return;
    this.dispatchEvent(new CustomEvent("menu-select", {
      detail: { id: item.id, path, item },
      bubbles: true,
      composed: true,
    }));
    this.closeAll();
  }

  private onItemKeydown(e: KeyboardEvent, item: MenuItemAction, path: MenuPath, parentPath: MenuPath): void {
    if (item.disabled) return;
    if (e.key === "ArrowRight" && item.children?.length) {
      e.preventDefault();
      this.open(path);
      requestAnimationFrame(() => this.focusFirst(path));
    } else if (e.key === "ArrowLeft" && parentPath.length > 0) {
      e.preventDefault();
      this._openPath = parentPath;
      requestAnimationFrame(() => this.focusButton(parentPath));
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      this.focusSibling(path, e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      this.focusBoundary(path, e.key === "End");
    } else if (e.key === "Tab") {
      // Menus are a single tab stop: Tab leaves and dismisses.
      this.closeAll();
    } else if (this.typeAhead(e.currentTarget as HTMLElement, e)) {
      e.preventDefault();
    }
  }

  private focusFirst(path: MenuPath): void {
    const panel = this.renderRoot.querySelector(`[data-panel-path="${path.join("|")}"]`);
    const first = panel?.querySelector(
      'button[data-path]:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) as HTMLElement | null;
    first?.focus();
  }

  private focusLast(path: MenuPath): void {
    const panel = this.renderRoot.querySelector(`[data-panel-path="${path.join("|")}"]`);
    const items = [
      ...(panel?.querySelectorAll<HTMLElement>("button[data-path]:not([disabled])") ?? []),
    ];
    items[items.length - 1]?.focus();
  }

  private focusButton(path: MenuPath): void {
    const button = this.renderRoot.querySelector(`[data-path="${path.join("|")}"]`) as HTMLElement | null;
    button?.focus();
  }

  private focusSibling(path: MenuPath, delta: number): void {
    const own = this.renderRoot.querySelector(`[data-path="${path.join("|")}"]`);
    if (!own) return;
    const container = own.closest('[role="menu"], [role="menubar"]');
    // Skip disabled entries so arrows never land on an unreachable item.
    const buttons = [
      ...(container?.querySelectorAll<HTMLElement>("button[data-path]:not([disabled])") ?? []),
    ];
    if (buttons.length === 0) return;
    const index = buttons.indexOf(own as HTMLElement);
    const start = index < 0 ? 0 : index;
    const next = buttons[(start + delta + buttons.length) % buttons.length];
    next?.focus();
  }

  private focusBoundary(path: MenuPath, last: boolean): void {
    const own = this.renderRoot.querySelector(`[data-path="${path.join("|")}"]`);
    if (!own) return;
    const container = own.closest('[role="menu"], [role="menubar"]');
    const buttons = [
      ...(container?.querySelectorAll<HTMLElement>("button[data-path]:not([disabled])") ?? []),
    ];
    (last ? buttons[buttons.length - 1] : buttons[0])?.focus();
  }

  // Root items share one tab stop (roving tabindex). The index is clamped at
  // render time so a disabled/removed item never becomes the tab stop.
  private activeRootIndex(): number {
    const roots = this.rootButtons();
    if (roots.length === 0) return 0;
    if (this._activeRoot >= 0 && this._activeRoot < roots.length) return this._activeRoot;
    return 0;
  }

  private rootButtons(): HTMLButtonElement[] {
    return [...this.renderRoot.querySelectorAll<HTMLButtonElement>(".menubar button[data-path]")]
      .filter((button) => !button.disabled);
  }

  private moveRoot(delta: number): void {
    const roots = this.rootButtons();
    if (roots.length === 0) return;
    const current = roots.findIndex(
      (button) => button === (this.renderRoot as ShadowRoot).activeElement,
    );
    const start = current < 0 ? this.activeRootIndex() : current;
    const next = (start + delta + roots.length) % roots.length;
    this._activeRoot = next;
    roots[next]?.focus();
  }

  private focusRoot(key: string): void {
    const roots = this.rootButtons();
    const index = roots.findIndex((button) => button.getAttribute("data-path") === key);
    if (index >= 0) this._activeRoot = index;
  }

  private focusRootBoundary(index: number): void {
    const roots = this.rootButtons();
    if (roots.length === 0) return;
    const target = index < 0 ? roots.length - 1 : 0;
    this._activeRoot = target;
    roots[target]?.focus();
  }

  // Menubar typeahead: a short buffered prefix jumps to the next matching
  // item inside the focused menu (or across roots at the menubar).
  private typeAhead(from: HTMLElement, event: KeyboardEvent): boolean {
    if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }
    const container = from.closest('[role="menu"]') ?? from.closest('[role="menubar"]');
    // Each menu keeps its own prefix: moving from a root into a panel starts a
    // fresh match instead of extending the menubar search.
    if (container !== this.typeaheadContainer) {
      this.typeaheadBuffer = "";
      this.typeaheadContainer = container;
    }
    this.typeaheadBuffer += event.key.toLowerCase();
    if (this.typeaheadTimer) clearTimeout(this.typeaheadTimer);
    this.typeaheadTimer = setTimeout(() => (this.typeaheadBuffer = ""), 600);
    const buttons = [
      ...(container?.querySelectorAll<HTMLElement>("button[data-path]:not([disabled])") ?? []),
    ];
    if (buttons.length === 0) return false;
    const start = Math.max(0, buttons.indexOf(from));
    const ordered = [...buttons.slice(start + 1), ...buttons.slice(0, start + 1)];
    const hit = ordered.find((button) =>
      (button.textContent ?? "").trim().toLowerCase().startsWith(this.typeaheadBuffer),
    );
    hit?.focus();
    return true;
  }

  private onRootKeydown(
    event: KeyboardEvent,
    item: MenuItemAction,
    path: MenuPath,
  ): void {
    if (item.disabled) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      this.moveRoot(event.key === "ArrowRight" ? 1 : -1);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      this.focusRootBoundary(event.key === "End" ? -1 : 0);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!item.children?.length) return;
      event.preventDefault();
      this.open(path);
      requestAnimationFrame(() => {
        if (event.key === "ArrowUp") this.focusLast(path);
        else this.focusFirst(path);
      });
      return;
    }
    if (this.typeAhead(event.currentTarget as HTMLElement, event)) event.preventDefault();
  }

  private renderPanel(items: MenuItem[], path: MenuPath, rootAlign?: "left" | "right"): TemplateResult {
    const root = path.length === 1;
    const alignRight = root && (rootAlign === "right" || this.align === "right");
    const hasChildren = items.some((item) => "children" in item && !!item.children?.length);
    return html`
      <div
        class="panel ${alignRight ? "align-right" : ""} ${root ? "" : "submenu"} ${hasChildren ? "has-children" : "leaf"} ${root && this.placement === "up" ? "up" : ""}"
        role="menu"
        popover="manual"
        data-panel-path=${path.join("|")}
      >
        ${items.map((item, index) => this.renderPanelItem(item, path, index))}
      </div>
    `;
  }

  private renderPanelItem(item: MenuItem, parentPath: MenuPath, index: number): TemplateResult {
    if (item.kind === "separator") {
      return html`<div class="sep" role="separator"></div>`;
    }
    if (item.kind === "custom") {
      return html`<div
        class="custom"
        role="none"
        data-menu-id=${item.id}
        @click=${(e: Event) => e.stopPropagation()}
      >${item.render()}</div>`;
    }
    const path = [...parentPath, item.id || `item-${index}`];
    const hasChildren = !!item.children?.length;
    return html`
      <div
        class="sub-wrap"
        role="none"
        @mouseenter=${() => !item.disabled && hasChildren && this.hoverSubmenu(path, parentPath)}
        @mouseleave=${() => hasChildren && this.leavePath(path)}
      >
        <button
          class="item ${this.isOpen(path) && this._openPath.length === path.length ? "open" : ""} ${item.danger ? "danger" : ""}"
          role="menuitem"
          tabindex="-1"
          data-path=${path.join("|")}
          data-menu-id=${item.id}
          ?disabled=${item.disabled}
          aria-haspopup=${hasChildren ? "menu" : "false"}
          aria-expanded=${hasChildren ? String(this.isOpen(path)) : "false"}
          @click=${(e: Event) => {
            e.stopPropagation();
            if (item.disabled) return;
            if (hasChildren) this.toggle(path);
            else this.select(item, path);
          }}
          @keydown=${(e: KeyboardEvent) => this.onItemKeydown(e, item, path, parentPath)}
        >
          <span>${item.label}</span>
          ${hasChildren ? html`<span class="chevron">▸</span>` : null}
        </button>
        ${hasChildren && this.isOpen(path) ? this.renderPanel(item.children ?? [], path) : null}
      </div>
    `;
  }

  private renderAccordion(items: MenuItem[], parentPath: MenuPath): TemplateResult {
    return html`
      <div
        class="panel compact"
        role="menu"
        popover="manual"
        data-panel-path=${parentPath.join("|")}
      >
        ${items.map((item, index) => this.renderAccordionItem(item, parentPath, index))}
      </div>
    `;
  }

  private renderAccordionItem(item: MenuItem, parentPath: MenuPath, index: number): TemplateResult {
    if (item.kind === "separator") {
      return html`<div class="sep" role="separator"></div>`;
    }
    if (item.kind === "custom") {
      return html`<div
        class="custom"
        role="none"
        data-menu-id=${item.id}
        @click=${(e: Event) => e.stopPropagation()}
      >${item.render()}</div>`;
    }
    const path = [...parentPath, item.id || `item-${index}`];
    const hasChildren = !!item.children?.length;
    if (!hasChildren) {
      return html`<button
        class="item ${item.danger ? "danger" : ""}"
        role="menuitem"
        tabindex="-1"
        data-path=${path.join("|")}
        data-menu-id=${item.id}
        ?disabled=${item.disabled}
        @click=${(e: Event) => {
          e.stopPropagation();
          this.select(item, path);
        }}
        @keydown=${(e: KeyboardEvent) => this.onItemKeydown(e, item, path, parentPath)}
      >${item.label}</button>`;
    }
    const open = this.isOpen(path);
    return html`
      <div class="acc" role="none">
        <button
          class="item acc-head ${open ? "open" : ""}"
          role="menuitem"
          tabindex="-1"
          data-path=${path.join("|")}
          data-menu-id=${item.id}
          aria-haspopup="menu"
          aria-expanded=${String(open)}
          ?disabled=${item.disabled}
          @click=${(e: Event) => {
            e.stopPropagation();
            if (item.disabled) return;
            this.toggle(path);
          }}
          @keydown=${(e: KeyboardEvent) => this.onItemKeydown(e, item, path, parentPath)}
        >
          <span>${item.label}</span>
          <span class="chevron">${open ? "▾" : "▸"}</span>
        </button>
        ${open
          ? html`<div class="acc-body" role="group" data-panel-path=${path.join("|")}>
              ${(item.children ?? []).map((child, childIndex) =>
                this.renderAccordionItem(child, path, childIndex),
              )}
            </div>`
          : null}
      </div>
    `;
  }

  private renderCompact(): TemplateResult {
    const rootId = "__compact";
    const path = [rootId];
    const rootItem: MenuItemAction = {
      id: rootId,
      label: this.compactLabel || this.label || "Menu",
      children: this.items,
    };
    const open = this.isOpen(path);
    return html`
      <nav
        class="menubar compact"
        role="menubar"
        aria-label=${this.label || "Main menu"}
        aria-orientation="horizontal"
        @keydown=${this.onNavKeydown}
      >
        <div class="root" role="none">
          <button
            class="menu-button ${open ? "open" : ""}"
            role="menuitem"
            data-path=${rootId}
            tabindex="0"
            aria-haspopup="menu"
            aria-expanded=${open}
            @click=${(e: Event) => {
              e.stopPropagation();
              this.toggle(path);
            }}
            @keydown=${(e: KeyboardEvent) => this.onRootKeydown(e, rootItem, path)}
          >${rootItem.label} <span class="chevron">▾</span></button>
          ${open ? this.renderAccordion(this.items, path) : null}
        </div>
      </nav>
    `;
  }

  private renderRootItem(item: MenuItem, index: number, tabStop: string | null): TemplateResult {
    if (item.kind === "separator") {
      return html`<div class="sep" role="separator"></div>`;
    }
    if (item.kind === "custom") {
      return html`<div
        class="custom"
        role="none"
        data-menu-id=${item.id}
        @click=${(e: Event) => e.stopPropagation()}
      >${item.render()}</div>`;
    }
    const path = [item.id || `root-${index}`];
    const key = path.join("|");
    const tabindex = key === tabStop ? "0" : "-1";
    const hasChildren = !!item.children?.length;
    if (!hasChildren) {
      return html`<button
        class="menu-button"
        role="menuitem"
        data-path=${key}
        data-menu-id=${item.id}
        tabindex=${tabindex}
        ?disabled=${item.disabled}
        @focus=${() => this.focusRoot(key)}
        @click=${() => this.select(item, path)}
        @keydown=${(e: KeyboardEvent) => this.onRootKeydown(e, item, path)}
      >${item.label}</button>`;
    }
    return html`
      <div
        class="root"
        role="none"
        @mouseenter=${() => !item.disabled && this.hoverRoot(item.id)}
        @mouseleave=${() => this.leavePath(path)}
      >
        <button
          class="menu-button ${this.isOpen(path) ? "open" : ""}"
          role="menuitem"
          data-path=${key}
          data-menu-id=${item.id}
          tabindex=${tabindex}
          aria-haspopup="menu"
          aria-expanded=${this.isOpen(path)}
          ?disabled=${item.disabled}
          @focus=${() => this.focusRoot(key)}
          @click=${(e: Event) => {
            e.stopPropagation();
            if (item.disabled) return;
            this.toggle(path);
          }}
          @keydown=${(e: KeyboardEvent) => this.onRootKeydown(e, item, path)}
        >${item.label} <span class="chevron">▾</span></button>
        ${this.isOpen(path) ? this.renderPanel(item.children ?? [], path, item.align) : null}
      </div>
    `;
  }

  protected updated(): void {
    // Panels live in the top layer so an ancestor's `overflow: hidden` (the
    // prompt bar inside the chat column) cannot clip them and no sibling
    // stacking context can paint over them.
    this.openPanels();
    requestAnimationFrame(() => this.adjustPanels());
  }

  private openPanels(): void {
    const panels = this.renderRoot.querySelectorAll<HTMLElement>(".panel");
    for (const panel of panels) {
      if (typeof panel.showPopover !== "function") continue;
      if (panel.matches(":popover-open")) continue;
      try {
        panel.showPopover();
      } catch {
        // Fall back to a normal fixed-position panel rather than leaving the
        // element hidden by the popover UA rule.
        panel.removeAttribute("popover");
      }
    }
  }

  private adjustPanels(): void {
    const margin = 8;
    const panels = this.renderRoot.querySelectorAll<HTMLElement>(".panel");
    for (const panel of panels) {
      panel.classList.remove("flip-x", "flip-y");
      const anchorEl = panel.parentElement;
      if (!anchorEl) continue;
      const anchor = anchorEl.getBoundingClientRect();
      const submenu = panel.classList.contains("submenu");
      const alignRight = panel.classList.contains("align-right");
      const up = panel.classList.contains("up");
      panel.style.maxHeight = `${Math.max(160, window.innerHeight - margin * 2)}px`;
      const measured = panel.getBoundingClientRect();
      if (measured.width === 0 && measured.height === 0) continue;
      const width = measured.width;
      const height = Math.min(measured.height, window.innerHeight - margin * 2);

      // Vertical: below the anchor, above it for drop-up menus, clamped.
      let top = submenu ? anchor.top - 6 : anchor.bottom + 4;
      if (up) top = anchor.top - height - 4;
      if (top + height > window.innerHeight - margin) {
        panel.classList.add("flip-y");
        top = anchor.top - height - 4;
      }
      if (top + height > window.innerHeight - margin) top = window.innerHeight - height - margin;
      if (top < margin) top = margin;

      // Horizontal: left of the anchor, right-aligned for right roots;
      // submenus open to the right and flip to the left when short on room.
      let left = submenu ? anchor.right + 4 : anchor.left;
      if (alignRight) left = anchor.right - width;
      if (left + width > window.innerWidth - margin) {
        panel.classList.add("flip-x");
        left = submenu ? anchor.left - width - 4 : anchor.right - width;
      }
      if (left < margin) left = margin;

      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
    }
  }

  private onNavKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Tab" && this._openPath.length > 0) this.closeAll();
  };

  render() {
    if (this.compact) return this.renderCompact();
    const rootButtons = this.rootButtons();
    const activePath =
      rootButtons.length > 0
        ? rootButtons[this.activeRootIndex()]?.getAttribute("data-path") ?? null
        : null;
    let tabStop = activePath;
    if (!tabStop) {
      for (const item of this.items) {
        if (item.kind === "separator" || item.kind === "custom" || item.disabled) continue;
        tabStop = item.id || `root-${this.items.indexOf(item)}`;
        break;
      }
    }
    return html`
      <nav
        class="menubar"
        role="menubar"
        aria-label=${this.label || "Main menu"}
        aria-orientation="horizontal"
        @keydown=${this.onNavKeydown}
      >
        ${this.items.map((item, index) => this.renderRootItem(item, index, tabStop))}
      </nav>
    `;
  }
}

customElements.define("app-menu", AppMenu);
