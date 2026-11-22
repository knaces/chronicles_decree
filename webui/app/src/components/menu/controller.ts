import type { MenuPath } from "./types";
import { MenuTypeahead } from "./typeahead";

const HOVER_OPEN_MS = 80;
const HOVER_CLOSE_MS = 150;

export interface MenuControllerOptions {
  /** Called whenever the open path changes, including delayed hover closes. */
  onChange?: (path: MenuPath) => void;
  /** Called when a close/keyboard action should restore focus to a path. */
  onFocusRequest?: (path: MenuPath) => void;
  /** Hover delay before a menu opens (default 80 ms). */
  hoverOpenMs?: number;
  /** Hover delay before an open submenu closes (default 150 ms). */
  hoverCloseMs?: number;
}

/**
 * Open-path state machine for menu surfaces: nested open paths, delayed
 * hover open/close, and the typeahead buffer. It owns no DOM, so a second
 * surface (context menu, command palette) can reuse the same behavior.
 *
 * The controller owns the path; the host mirrors it for rendering (via
 * `onChange`) and performs the focus work it asks for (via `onFocusRequest`).
 */
export class MenuController {
  readonly typeahead = new MenuTypeahead();
  private path: MenuPath = [];
  private openTimer?: ReturnType<typeof setTimeout>;
  private closeTimer?: ReturnType<typeof setTimeout>;
  private readonly hoverOpenMs: number;
  private readonly hoverCloseMs: number;

  constructor(private readonly options: MenuControllerOptions = {}) {
    this.hoverOpenMs = options.hoverOpenMs ?? HOVER_OPEN_MS;
    this.hoverCloseMs = options.hoverCloseMs ?? HOVER_CLOSE_MS;
  }

  /** Current open path ([] = closed). Read-only view. */
  get openPath(): readonly string[] {
    return this.path;
  }

  get isOpenAny(): boolean {
    return this.path.length > 0;
  }

  isOpen(path: MenuPath): boolean {
    if (path.length === 0 || path.length > this.path.length) return false;
    return path.every((id, i) => this.path[i] === id);
  }

  open(path: MenuPath): void {
    this.assign(path);
    this.clearTimers();
  }

  /** Replace the path without clearing hover timers (arrow-key navigation). */
  setPath(path: MenuPath): void {
    this.assign(path);
  }

  closeAll(restoreFocus = false): void {
    const root = this.path[0];
    this.assign([]);
    this.clearTimers();
    if (restoreFocus && root) this.options.onFocusRequest?.([root]);
  }

  closeDeepest(): void {
    if (this.path.length === 0) return;
    if (this.path.length === 1) {
      this.closeAll(true);
      return;
    }
    const parent = this.path.slice(0, -1);
    this.assign(parent);
    this.clearTimers();
    this.options.onFocusRequest?.(parent);
  }

  toggle(path: MenuPath): void {
    if (this.isOpen(path) && this.path.length === path.length) {
      this.assign(path.slice(0, -1));
      this.clearTimers();
      return;
    }
    this.open(path);
  }

  /** Hovering a root switches roots only while a menu is already open. */
  hoverRoot(id: string): void {
    if (this.path.length === 0) return;
    this.clearTimers();
    this.openTimer = setTimeout(() => this.open([id]), this.hoverOpenMs);
  }

  /** Hovering a submenu opens it only when its parent is already open. */
  hoverSubmenu(path: MenuPath, parentPath: MenuPath): void {
    if (!this.isOpen(parentPath)) return;
    this.clearTimers();
    this.openTimer = setTimeout(() => this.open(path), this.hoverOpenMs);
  }

  leavePath(path: MenuPath): void {
    if (this.path.length < path.length) return;
    if (!this.isOpen(path)) return;
    this.clearTimers();
    this.closeTimer = setTimeout(() => {
      this.closeTimer = undefined;
      const stillOpen = path.every((id, i) => this.path[i] === id);
      if (stillOpen && this.path.length >= path.length) {
        this.assign(this.path.slice(0, -1));
      }
    }, this.hoverCloseMs);
  }

  clearTimers(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.openTimer = undefined;
    this.closeTimer = undefined;
  }

  reset(): void {
    this.path = [];
    this.clearTimers();
    this.typeahead.reset();
  }

  private assign(path: MenuPath): void {
    this.path = [...path];
    this.options.onChange?.(this.path);
  }
}
