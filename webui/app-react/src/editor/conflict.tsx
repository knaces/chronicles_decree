// Conditional-write conflict UI (ui-editor-shell.md 4.10, E-18, A-12).
//
// Two server shapes reach the client: the UI-state row 409
// (`UiStateConflictError`, token = the row `revision`) and the A-12 writer 409
// (`{ code: "conflict" | "updatedAt_conflict", current }`, token =
// `updatedAt`/`updated_at`). `normalizeConflict` maps both to one
// `DraftConflict`, so the draft controller and this Alert have one contract;
// any other error returns `null`, so a non-conflict never renders conflict UI.
//
// The Alert is the only conflict vocabulary (E-08): Reload is the safe default
// and Overwrite is visually secondary, both text buttons (never icon-only).
// Nothing here fabricates a conflict: the caller renders it only from a channel
// the controller put into `conflict` after an actual 409.

import type { ReactElement } from "react";
import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { UiStateConflictError } from "../host/ui-state-client";
import { opaqueToken } from "./draft-store";
import type { DraftToken } from "./draft-store";

export interface DraftConflict {
  channelId: string;
  message: string;
  /** The 409 row value; `undefined` when the server shape carries none. */
  current?: unknown;
  currentToken?: DraftToken;
}

const FALLBACK_MESSAGE = "This item was changed in another window.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** "history" -> "History", "party-defaults" -> "Party defaults". */
export function channelLabel(channelId: string): string {
  const words = channelId
    .split(/[-_.\s]+/)
    .filter((word) => word !== "");
  if (words.length === 0) return channelId;
  return words
    .map((word, index) => {
      // Sentence case: a lowercase id keeps its later words lowercase.
      const text = word === word.toLowerCase() ? word.toLowerCase() : word;
      if (index > 0) return text;
      return text.charAt(0).toUpperCase() + text.slice(1);
    })
    .join(" ");
}

/**
 * One 409, one `DraftConflict`. `UiStateConflictError` carries the current row
 * (value + integer revision token); the A-12 shape carries the row with an
 * `updatedAt`/`updated_at` token. Anything else is not a conflict.
 */
export function normalizeConflict(channelId: string, error: unknown): DraftConflict | null {
  if (error instanceof UiStateConflictError) {
    const row = error.current;
    return {
      channelId,
      message: error.message !== "" ? error.message : FALLBACK_MESSAGE,
      current: row?.value,
      currentToken: row ? String(row.revision) : "",
    };
  }
  if (!isRecord(error)) return null;
  const code = error.code;
  if (code !== "conflict" && code !== "updatedAt_conflict") return null;
  const current = isRecord(error.current) ? error.current : undefined;
  const message = typeof error.message === "string" && error.message !== ""
    ? error.message
    : FALLBACK_MESSAGE;
  // A row that wraps the value (`{ value, updatedAt }`) is adopted by value;
  // a flat row (`{ updatedAt, ...fields }`) is adopted whole.
  const value = current && "value" in current ? current.value : current;
  return {
    channelId,
    message,
    current: value,
    currentToken: opaqueToken(current ? (current.updatedAt ?? current.updated_at) : undefined),
  };
}

export interface ConflictAlertProps {
  conflict: DraftConflict;
  onReload(): void;
  onOverwrite(): void;
}

/**
 * "Changed elsewhere": Reload (default) adopts the server row and drops local
 * edits; Overwrite (subtle) is the only unconditional write and is always a
 * deliberate second choice.
 */
export function ConflictAlert({
  conflict,
  onReload,
  onOverwrite,
}: ConflictAlertProps): ReactElement {
  const label = channelLabel(conflict.channelId);
  return (
    <Alert
      color="yellow"
      variant="light"
      title="Changed elsewhere"
      data-ui-conflict={conflict.channelId}
    >
      <Stack gap={6}>
        <Text size="sm">
          {`${label} was changed in another window.`}
        </Text>
        <Text size="xs" c="dimmed">
          Reload replaces your local edits with the version from the server.
        </Text>
        <Group gap="xs" justify="flex-end">
          <Button
            size="compact-sm"
            variant="default"
            onClick={onReload}
            data-ui-conflict-reload
          >
            Reload
          </Button>
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={onOverwrite}
            data-ui-conflict-overwrite
          >
            Overwrite
          </Button>
        </Group>
      </Stack>
    </Alert>
  );
}
