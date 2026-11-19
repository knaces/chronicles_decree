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
    _openPath: { state: true },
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
        gap: 4px;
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
      .chevron {
        margin-left: auto;
        font-size: 10px;
        opacity: 0.7;
      }
      .panel {
        position: absolute;
        left: 0;
        top: calc(100% + 4px);
        z-index: 200;
        min-width: 190px;
        max-height: calc(100vh - 16px);
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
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
      .panel.align-right {
        left: auto;
        right: 0;
      }
      .panel.flip-y {
        top: auto;
        bottom: calc(100% + 4px);
      }
      .panel.flip-x {
        left: auto;
        right: 0;
      }
      .panel.up {
        top: auto;
        bottom: calc(100% + 4px);
      }
      .panel.submenu {
        left: calc(100% + 4px);
        top: -6px;
      }
      .panel.submenu.flip-x {
        left: auto;
        right: calc(100% + 4px);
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
        gap: 4px;
        padding: 2px;
      }
      .custom-row {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--muted);
        white-space: nowrap;
      }
      .custom-row input[type="range"] {
        width: 90px;
      }
    `,
  ];

  declare items: MenuItem[];
  declare align: "left" | "right";
  declare placement: "down" | "up";
  declare _openPath: MenuPath;
  private openTimer?: ReturnType<typeof setTimeout>;
  private closeTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    super();
    this.items = [];
    this.align = "left";
    this.placement = "down";
    this._openPath = [];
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
    }
  }

  private focusFirst(path: MenuPath): void {
    const panel = this.renderRoot.querySelector(`[data-panel-path="${path.join("|")}"]`);
    const first = panel?.querySelector(
      'button[data-path]:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) as HTMLElement | null;
    first?.focus();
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

  private renderPanel(items: MenuItem[], path: MenuPath, rootAlign?: "left" | "right"): TemplateResult {
    const root = path.length === 1;
    const alignRight = root && (rootAlign === "right" || this.align === "right");
    const hasChildren = items.some((item) => "children" in item && !!item.children?.length);
    return html`
      <div
        class="panel ${alignRight ? "align-right" : ""} ${root ? "" : "submenu"} ${hasChildren ? "has-children" : "leaf"} ${root && this.placement === "up" ? "up" : ""}"
        role="menu"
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
        data-menu-id=${item.id}
        @click=${(e: Event) => e.stopPropagation()}
      >${item.render()}</div>`;
    }
    const path = [...parentPath, item.id || `item-${index}`];
    const hasChildren = !!item.children?.length;
    return html`
      <div
        class="sub-wrap"
        @mouseenter=${() => !item.disabled && hasChildren && this.hoverSubmenu(path, parentPath)}
        @mouseleave=${() => hasChildren && this.leavePath(path)}
      >
        <button
          class="item ${this.isOpen(path) && this._openPath.length === path.length ? "open" : ""} ${item.danger ? "danger" : ""}"
          role="menuitem"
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

  private renderRootItem(item: MenuItem, index: number): TemplateResult {
    if (item.kind === "separator") {
      return html`<div class="sep" role="separator"></div>`;
    }
    if (item.kind === "custom") {
      return html`<div
        class="custom"
        data-menu-id=${item.id}
        @click=${(e: Event) => e.stopPropagation()}
      >${item.render()}</div>`;
    }
    const path = [item.id || `root-${index}`];
    const hasChildren = !!item.children?.length;
    if (!hasChildren) {
      return html`<button
        class="menu-button"
        role="menuitem"
        data-path=${path.join("|")}
        data-menu-id=${item.id}
        ?disabled=${item.disabled}
        @click=${() => this.select(item, path)}
        @keydown=${(e: KeyboardEvent) => this.onItemKeydown(e, item, path, [])}
      >${item.label}</button>`;
    }
    return html`
      <div
        class="root"
        @mouseenter=${() => !item.disabled && this.hoverRoot(item.id)}
        @mouseleave=${() => this.leavePath(path)}
      >
        <button
          class="menu-button ${this.isOpen(path) ? "open" : ""}"
          role="menuitem"
          data-path=${path.join("|")}
          data-menu-id=${item.id}
          aria-haspopup="menu"
          aria-expanded=${this.isOpen(path)}
          ?disabled=${item.disabled}
          @click=${(e: Event) => {
            e.stopPropagation();
            if (item.disabled) return;
            this.toggle(path);
          }}
          @keydown=${(e: KeyboardEvent) => this.onItemKeydown(e, item, path, [])}
        >${item.label} <span class="chevron">▾</span></button>
        ${this.isOpen(path) ? this.renderPanel(item.children ?? [], path, item.align) : null}
      </div>
    `;
  }

  protected updated(): void {
    requestAnimationFrame(() => this.adjustPanels());
  }

  private adjustPanels(): void {
    const panels = this.renderRoot.querySelectorAll<HTMLElement>(".panel");
    const margin = 8;
    for (const panel of panels) {
      panel.classList.remove("flip-x", "flip-y");
      const measured = panel.getBoundingClientRect();
      if (measured.width === 0 && measured.height === 0) continue;
      const submenu = panel.classList.contains("submenu");
      const alignRight = panel.classList.contains("align-right");
      let rect = measured;
      if (submenu) {
        if (rect.right > window.innerWidth - margin) panel.classList.add("flip-x");
      } else if (alignRight) {
        if (rect.left < margin) panel.classList.remove("align-right");
      } else if (rect.right > window.innerWidth - margin) {
        panel.classList.add("flip-x");
      }
      rect = panel.getBoundingClientRect();
      if (rect.bottom > window.innerHeight - margin) {
        panel.classList.add("flip-y");
      }
    }
  }

  render() {
    return html`
      <nav class="menubar" role="menubar">
        ${this.items.map((item, index) => this.renderRootItem(item, index))}
      </nav>
    `;
  }
}

customElements.define("app-menu", AppMenu);
