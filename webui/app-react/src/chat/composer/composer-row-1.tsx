// Composer row 1: the required group (ui-composer-jobs.md C-1, C-2, P2-11).
// Token meter, textarea, Send/Stop. Nothing here may enter an overflow menu at
// any width: this is the one hard-pinned group, so the commit control is always
// reachable (G-3, G-4). The textarea takes the remaining space with
// `min-width: 0`; it is the only `overflow-y` in the composer feature.

import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode, RefObject } from "react";
import { Group } from "@mantine/core";
import { useAutosize } from "./use-autosize";
import { AUTOSIZE_MAX_HEIGHT_CSS } from "./use-autosize";

export interface ComposerRow1Props {
  meter: ReactNode;
  send: ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  placeholder?: string;
  readOnly?: boolean;
  /** Caret is forwarded so the slash menu can filter and insert in place. */
  onChange(value: string, caret: number): void;
  onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void;
  onSelect?(caret: { start: number; end: number }): void;
  onFocus?(): void;
  onBlur?(): void;
  slashOpen?: boolean;
  activeDescendant?: string;
  slashListId?: string;
}

const ROW_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "flex-end",
  gap: "var(--ui-space-2)",
  minWidth: 0,
  width: "100%",
  flexWrap: "nowrap",
};

const TEXTAREA_STYLE: CSSProperties = {
  flex: 1,
  minWidth: 0,
  resize: "none",
  overflowY: "auto",
  maxHeight: AUTOSIZE_MAX_HEIGHT_CSS,
  border: "1px solid var(--ui-border)",
  borderRadius: "var(--ui-radius-md)",
  background: "var(--ui-panel)",
  color: "var(--ui-text)",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-body)",
  lineHeight: "var(--ui-line-height)",
  padding: "var(--ui-space-2)",
};

export function ComposerRow1({
  meter,
  send,
  textareaRef,
  text,
  placeholder,
  readOnly = false,
  onChange,
  onKeyDown,
  onSelect,
  onFocus,
  onBlur,
  slashOpen = false,
  activeDescendant,
  slashListId,
}: ComposerRow1Props): ReactElement {
  useAutosize(textareaRef, text);
  return (
    <Group style={ROW_STYLE} gap={0} data-composer-row="1" data-toolbar-group="required">
      <div style={{ display: "inline-flex", alignItems: "flex-end", paddingBlock: "var(--ui-space-2)" }}>
        {meter}
      </div>
      <textarea
        ref={textareaRef}
        id="composer"
        value={text}
        rows={1}
        placeholder={placeholder}
        readOnly={readOnly}
        aria-label="Message"
        aria-multiline="true"
        role="combobox"
        aria-expanded={slashOpen}
        aria-controls={slashOpen ? slashListId : undefined}
        aria-activedescendant={slashOpen ? activeDescendant : undefined}
        aria-autocomplete="list"
        data-composer-input
        style={TEXTAREA_STYLE}
        onChange={(event) =>
          onChange(event.currentTarget.value, event.currentTarget.selectionStart ?? 0)
        }
        onKeyDown={onKeyDown}
        onSelect={(event) => {
          const element = event.currentTarget;
          onSelect?.({ start: element.selectionStart ?? 0, end: element.selectionEnd ?? 0 });
        }}
        onFocus={onFocus}
        onBlur={onBlur}
      />
      <div style={{ display: "inline-flex", alignItems: "flex-end", paddingBlock: "var(--ui-space-2)" }}>
        {send}
      </div>
    </Group>
  );
}
