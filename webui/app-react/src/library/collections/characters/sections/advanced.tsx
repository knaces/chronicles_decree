// Character Advanced tab (ui-collections-guided.md 6.7, Lit
// `character-editor.ts` advanced panel). `config` is a verbatim JSON escape
// hatch that is never part of a prompt; invalid JSON blocks Save with the inline
// error the surface owns.

import type { ReactElement } from "react";
import { Alert, Stack, Text, Textarea } from "@mantine/core";

/** The config JSON escape hatch and its inline error. */
export interface CharacterAdvancedSectionProps {
  /** The controlled JSON text; the surface parses it into `config`. */
  configText: string;
  configError: string | null;
  onConfigTextChange(text: string): void;
}

/** The `config` JSON escape hatch. */
export function CharacterAdvancedSection({
  configText,
  configError,
  onConfigTextChange,
}: CharacterAdvancedSectionProps): ReactElement {
  return (
    <Stack gap="sm">
      <Text size="xs" c="dimmed">
        <strong>config JSON</strong> is an escape hatch for future or custom sheet fields. It
        is stored verbatim, is not part of any prompt, and normal editing never needs it.
        Leave it as <code>{"{}"}</code> unless a field is explicitly documented elsewhere.
      </Text>
      {configError ? (
        <Alert color="red" variant="light" title="Invalid config JSON" data-ui-character-config-error>
          {configError}
        </Alert>
      ) : null}
      <Textarea
        label="config JSON"
        autosize
        minRows={6}
        value={configText}
        onChange={(event) => onConfigTextChange(event.currentTarget.value)}
        data-ui-character-config
      />
    </Stack>
  );
}
