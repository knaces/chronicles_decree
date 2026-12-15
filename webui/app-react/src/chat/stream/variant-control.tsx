// Variant stepper for one message (ui-chat-stream.md 8, 9 A2.1): `n/m` from the
// annotation's `{index + 1, candidates.length}`, prev/next only. A measured
// width under 520 collapses the same two actions into a `Variants (n)` menu; an
// unmeasured width (0) stays inline so happy-dom and the first paint render the
// full control.
//
// Both paths carry `data-ui-variant-prev` / `data-ui-variant-next`, so the
// stream's surface-scoped Alt+Left/Right (13.3 D-14) can pick the first enabled
// control without knowing which path rendered; a turn may hold several.

import type { CSSProperties, ReactElement } from "react";
import { ActionIcon, Menu } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";

export interface VariantControlProps {
  index: number;
  total: number;
  onPrev?(): void;
  onNext?(): void;
  disabled?: boolean;
  /** Why the stepper cannot move (a live generation owns the slot). */
  disabledReason?: string;
  /** Rendered as a `Stop generation` entry while disabled. */
  onStop?(): void;
}

const NARROW_WIDTH = 520;

const ROOT_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "var(--ui-space-1)",
  minWidth: 0,
};

const COUNT_STYLE: CSSProperties = {
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  color: "var(--ui-muted)",
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
};

export function VariantControl({
  index,
  total,
  onPrev,
  onNext,
  disabled = false,
  disabledReason,
  onStop,
}: VariantControlProps): ReactElement {
  const { ref, width } = useElementSize<HTMLDivElement>();
  const narrow = width > 0 && width < NARROW_WIDTH;
  const label = `${index + 1}/${total}`;
  const atStart = index <= 0;
  const atEnd = index >= total - 1;
  const reason = disabled ? disabledReason : undefined;

  if (narrow) {
    return (
      <div ref={ref} data-variant-control style={ROOT_STYLE}>
        <Menu withinPortal position="bottom-end" shadow="md">
          <Menu.Target>
            <ActionIcon
              aria-label={`Variants (${total})`}
              variant="subtle"
              size="sm"
              disabled={disabled}
              title={reason}
            >
              <span data-variant-count style={COUNT_STYLE}>
                {label}
              </span>
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item
              leftSection={<IconChevronLeft size={16} aria-hidden />}
              disabled={disabled || atStart || !onPrev}
              title={reason}
              data-ui-variant-prev
              onClick={onPrev}
            >
              Previous variant
            </Menu.Item>
            <Menu.Item
              leftSection={<IconChevronRight size={16} aria-hidden />}
              disabled={disabled || atEnd || !onNext}
              title={reason}
              data-ui-variant-next
              onClick={onNext}
            >
              Next variant
            </Menu.Item>
            {disabled && onStop ? (
              <Menu.Item key="stop" onClick={onStop}>
                Stop generation
              </Menu.Item>
            ) : null}
          </Menu.Dropdown>
        </Menu>
      </div>
    );
  }

  return (
    <div ref={ref} data-variant-control style={ROOT_STYLE}>
      <ActionIcon
        aria-label="Previous variant"
        variant="subtle"
        size="sm"
        disabled={disabled || atStart || !onPrev}
        title={reason}
        data-ui-variant-prev
        onClick={onPrev}
      >
        <IconChevronLeft size={16} aria-hidden />
      </ActionIcon>
      <span data-variant-count style={COUNT_STYLE}>
        {label}
      </span>
      <ActionIcon
        aria-label="Next variant"
        variant="subtle"
        size="sm"
        disabled={disabled || atEnd || !onNext}
        title={reason}
        data-ui-variant-next
        onClick={onNext}
      >
        <IconChevronRight size={16} aria-hidden />
      </ActionIcon>
    </div>
  );
}
