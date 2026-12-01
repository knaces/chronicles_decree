import { html } from "lit";
import type { TemplateResult } from "lit";
import { measureComboboxMenu } from "./ui-combobox";
import type { MenuPosition } from "./ui-combobox";
import {
  pickerEmptyMessage,
  samePickerKey,
} from "./ui-picker-state";
import type { PickerKey, PickerOption } from "./ui-picker-state";
import "./ui-picker-option";
import "./ui-virtual-scroller";

// Picker menu geometry and list rendering. The picker owns the dropdown shell
// and query state; these helpers keep option-row wiring identical between the
// plain and virtual paths.

export interface PickerMenuMetrics {
  multiple: boolean;
  searchable: boolean;
  menuHeight: number;
  menuMinWidth: number;
}

/** Places the picker menu; multiple mode keeps the compact chip panel. */
export function measurePickerMenu(
  control: HTMLElement,
  metrics: PickerMenuMetrics,
): MenuPosition {
  return measureComboboxMenu(control, {
    desired: metrics.multiple ? 180 : metrics.menuHeight || 300,
    searchable: !metrics.multiple && metrics.searchable,
    minWidth: metrics.multiple ? 0 : metrics.menuMinWidth,
  });
}

export interface PickerMenuContext {
  listId: string;
  multiple: boolean;
  create: boolean;
  virtual: boolean;
  rowHeight: number;
  query: string;
  active: number;
  selectedKey: PickerKey | null;
  totalItems: number;
  emptyText: string;
  noResultsText: string;
  maxHeight: number;
  onChoose(option: PickerOption): void;
  onOptionAction(option: PickerOption, index: number): void;
}

export function renderPickerOption(
  option: PickerOption,
  index: number,
  ctx: PickerMenuContext,
): TemplateResult {
  const selected = !ctx.multiple && samePickerKey(option.key, ctx.selectedKey);
  const active = index === ctx.active;
  // `role`/`aria-selected` stay on the host so the listbox relationship is
  // readable by assistive tech even inside virtual-scroller's shadow root.
  return html`
    <ui-picker-option
      class="option"
      role="option"
      id=${`${ctx.listId}-opt-${index}`}
      aria-selected=${selected ? "true" : "false"}
      data-index=${index}
      style=${ctx.virtual && !ctx.multiple ? `height:${ctx.rowHeight}px` : ""}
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
      @click=${() => ctx.onChoose(option)}
      @option-action=${(event: CustomEvent<number>) => {
        event.stopPropagation();
        ctx.onOptionAction(option, event.detail);
      }}
    ></ui-picker-option>
  `;
}

export function renderPickerList(
  options: readonly PickerOption[],
  ctx: PickerMenuContext,
): TemplateResult {
  if (options.length === 0) {
    return html`<div class="empty">${pickerEmptyMessage(ctx)}</div>`;
  }
  if (!ctx.multiple && ctx.virtual) {
    const height = Math.min(options.length * ctx.rowHeight, ctx.maxHeight);
    const renderRow = (option: PickerOption, index: number) =>
      renderPickerOption(option, index, ctx);
    return html`
      <div class="options virtual" style="height:${Math.max(ctx.rowHeight, height)}px">
        <virtual-scroller
          .items=${options}
          .itemSize=${ctx.rowHeight}
          .renderItem=${renderRow}
          .itemKey=${(option: PickerOption) => option.key}
        ></virtual-scroller>
      </div>
    `;
  }
  return html`
    <div class="options" style="max-height:${ctx.maxHeight}px">
      ${options.map((option, index) => renderPickerOption(option, index, ctx))}
    </div>
  `;
}
