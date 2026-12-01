import {
  firstEnabledIndex,
  isComboboxOpenKey,
  lastEnabledIndex,
  moveComboboxActive,
} from "./ui-combobox";
import type { PickerKey, PickerOption } from "./ui-picker-state";

// Picker keyboard handling: single-mode command keys and multiple-mode chip
// editing. Movement and enabled-index rules stay in ui-combobox.ts; this module
// only maps keys to picker state transitions.

export interface PickerKeyContext {
  multiple: boolean;
  create: boolean;
  isOpen(): boolean;
  query(): string;
  isNavigated(): boolean;
  activeIndex(): number;
  values(): readonly PickerKey[];
  filteredOptions(): readonly PickerOption[];
  suggestionOptions(): readonly PickerOption[];
  openMenu(preserveQuery?: boolean): void;
  closeMenu(restoreFocus?: boolean): void;
  choose(option: PickerOption): void;
  commit(): void;
  removeValue(key: PickerKey): void;
  moveActive(delta: number): void;
  setActive(index: number): void;
  setNavigated(navigated: boolean): void;
  setQuery(query: string): void;
}

/** Dispatches a picker keydown; action-button keys stay local to the button. */
export function handlePickerKeydown(
  event: KeyboardEvent,
  ctx: PickerKeyContext,
): void {
  const origin = event.composedPath()[0];
  if (origin instanceof HTMLElement && origin.closest(".action")) return;
  if (ctx.multiple) {
    handlePickerMultiKey(event, ctx);
    return;
  }
  handlePickerSingleKey(event, ctx);
}

export function handlePickerSingleKey(
  event: KeyboardEvent,
  ctx: PickerKeyContext,
): void {
  const key = event.key;
  if (!ctx.isOpen()) {
    if (isComboboxOpenKey(key)) {
      event.preventDefault();
      ctx.openMenu();
    }
    return;
  }
  if (key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    ctx.closeMenu(!ctx.create);
    return;
  }
  if (key === "ArrowDown") {
    event.preventDefault();
    ctx.moveActive(1);
    return;
  }
  if (key === "ArrowUp") {
    event.preventDefault();
    ctx.moveActive(-1);
    return;
  }
  if (key === "Enter") {
    event.preventDefault();
    if (ctx.create && ctx.query().trim() && !ctx.isNavigated()) {
      // The custom value was already emitted on input; Enter just closes.
      ctx.closeMenu();
      return;
    }
    const options = ctx.filteredOptions();
    const index =
      ctx.activeIndex() >= 0 ? ctx.activeIndex() : firstEnabledIndex(options);
    const option = options[index];
    if (option) ctx.choose(option);
    return;
  }
  if (key === "Tab" && ctx.create) {
    ctx.closeMenu();
    return;
  }
  if (key === "Home") {
    if (isSearchOrigin(event)) return;
    event.preventDefault();
    ctx.setActive(firstEnabledIndex(ctx.filteredOptions()));
    ctx.setNavigated(true);
    return;
  }
  if (key === "End") {
    if (isSearchOrigin(event)) return;
    event.preventDefault();
    ctx.setActive(lastEnabledIndex(ctx.filteredOptions()));
    ctx.setNavigated(true);
  }
}

export function handlePickerMultiKey(
  event: KeyboardEvent,
  ctx: PickerKeyContext,
): void {
  const key = event.key;
  if (key === "ArrowDown" || key === "ArrowUp") {
    const list = ctx.suggestionOptions();
    if (list.length === 0) return;
    event.preventDefault();
    if (!ctx.isOpen()) ctx.openMenu(true);
    const delta = key === "ArrowDown" ? 1 : -1;
    ctx.setActive(moveComboboxActive(list, ctx.activeIndex(), delta));
    return;
  }
  if (key === "Home" || key === "End") {
    const list = ctx.suggestionOptions();
    if (list.length === 0) return;
    event.preventDefault();
    if (!ctx.isOpen()) ctx.openMenu(true);
    ctx.setActive(key === "Home" ? firstEnabledIndex(list) : lastEnabledIndex(list));
    return;
  }
  if (key === "Enter") {
    event.preventDefault();
    const list = ctx.suggestionOptions();
    const active = list[ctx.activeIndex()];
    if (ctx.isOpen() && active && !active.disabled) {
      ctx.choose(active);
    } else {
      ctx.commit();
    }
    return;
  }
  if (key === ",") {
    event.preventDefault();
    ctx.commit();
    return;
  }
  if (key === "Backspace" && !ctx.query() && ctx.values().length > 0) {
    event.preventDefault();
    ctx.removeValue(ctx.values()[ctx.values().length - 1]);
    return;
  }
  if (key === "Escape") {
    // Keep the first Escape for an open menu; a closed picker should let the
    // surrounding dialog handle it.
    if (ctx.isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      ctx.closeMenu();
    }
    ctx.setQuery("");
  }
}

function isSearchOrigin(event: KeyboardEvent): boolean {
  return event.composedPath()[0] instanceof HTMLInputElement;
}
