// One sparse-tab field (ui-remaining-surfaces.md 13 P5.5 D-5a-6, contract rows
// 12-13): its control, the inherited hint, and the per-field reset. The Images
// and History tabs render every field through this one shell, so the inheritance
// contract cannot drift between them:
//
// - the hint always names the value the pre-chat layer resolves
//   (`data-ui-chat-inherited`), whether or not this chat overrides the field, so
//   a reset always has a visible destination;
// - Reset writes a draft edit only (the one Save sends it as a `clear` key);
// - Reset is disabled while the field is not overridden, because a clear for a
//   key this chat never set is a no-op request.

import type { ReactElement, ReactNode } from "react";
import { Button, Group, Stack, Text } from "@mantine/core";

export interface SparseFieldProps {
  /** The override key: the per-field hook values. */
  fieldKey: string;
  /** What the field falls back to (already formatted for display). */
  inherited: string;
  /** True while this chat sets the key. */
  overridden: boolean;
  /** Optional hint under the control (the chat append/inherit rule). */
  hint?: string;
  children: ReactNode;
  onReset(): void;
}

export function SparseField({
  fieldKey,
  inherited,
  overridden,
  hint,
  children,
  onReset,
}: SparseFieldProps): ReactElement {
  return (
    <Stack gap={2} data-ui-chat-field={fieldKey}>
      {children}
      <Group justify="space-between" align="center" gap="xs" wrap="nowrap">
        <Text size="xs" c="dimmed" data-ui-chat-inherited={fieldKey}>
          {`Default: ${inherited}`}
        </Text>
        <Button
          size="compact-xs"
          variant="subtle"
          disabled={!overridden}
          onClick={onReset}
          title={`Return ${fieldKey} to the inherited value`}
          data-ui-chat-reset={fieldKey}
        >
          Reset
        </Button>
      </Group>
      {hint === undefined ? null : (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </Stack>
  );
}
