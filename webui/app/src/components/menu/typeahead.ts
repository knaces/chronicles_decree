// Buffered typeahead for the menus: keys accumulate per open container and
// focus the next item whose label starts with the prefix.
const RESET_MS = 600;

export class MenuTypeahead {
  private buffer = "";
  private container: Element | null = null;
  private timer?: ReturnType<typeof setTimeout>;

  /**
   * Feeds one printable key. Returns false for non-typeahead keys (or when the
   * container has no items) so the caller can handle the key itself.
   */
  feed(from: HTMLElement, event: KeyboardEvent): boolean {
    if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }
    const container = from.closest('[role="menu"]') ?? from.closest('[role="menubar"]');
    // Each menu keeps its own prefix: moving from a root into a panel starts a
    // fresh match instead of extending the menubar search.
    if (container !== this.container) {
      this.buffer = "";
      this.container = container;
    }
    this.buffer += event.key.toLowerCase();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => (this.buffer = ""), RESET_MS);
    const buttons = [
      ...(container?.querySelectorAll<HTMLElement>("button[data-path]:not([disabled])") ?? []),
    ];
    if (buttons.length === 0) return false;
    const start = Math.max(0, buttons.indexOf(from));
    const ordered = [...buttons.slice(start + 1), ...buttons.slice(0, start + 1)];
    const hit = ordered.find((button) =>
      (button.textContent ?? "").trim().toLowerCase().startsWith(this.buffer),
    );
    hit?.focus();
    return true;
  }

  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.buffer = "";
    this.container = null;
  }
}
